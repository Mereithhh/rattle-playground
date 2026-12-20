use std::path::PathBuf;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use tokio::sync::broadcast;

use crate::models::{
    Diagnostic, ExecutionMode, ExecutionResult, ExecutionStatus, StageDurations, StageEvent,
    Verdict,
};
use crate::runner::{ExecutionEngine, JobEvent, JobRequest};
use crate::visual::parse_visual_output;

#[derive(Clone)]
pub struct MockEngine {
    rattle_commit: String,
    step_delay_ms: u64,
}

impl MockEngine {
    pub fn new(rattle_commit: String) -> Self {
        Self {
            rattle_commit,
            step_delay_ms: 90,
        }
    }

    #[cfg(test)]
    pub fn fast_for_test(rattle_commit: String) -> Self {
        Self {
            rattle_commit,
            step_delay_ms: 0,
        }
    }

    async fn emit_stage(
        &self,
        tx: &broadcast::Sender<JobEvent>,
        stage: &str,
        started: Instant,
    ) -> u64 {
        if self.step_delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(self.step_delay_ms)).await;
        }
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let _ = tx.send(JobEvent::Stage(StageEvent {
            stage: stage.to_string(),
            elapsed_ms,
        }));
        elapsed_ms
    }
}

#[async_trait]
impl ExecutionEngine for MockEngine {
    fn backend_name(&self) -> &'static str {
        "mock"
    }

    fn is_mock(&self) -> bool {
        true
    }

    async fn execute(&self, req: JobRequest, tx: broadcast::Sender<JobEvent>) -> ExecutionResult {
        let started = Instant::now();
        let main_rt = req
            .files
            .get("src/main.rt")
            .map(String::as_str)
            .unwrap_or("");
        let specs = req
            .files
            .get("specs/Lib.antt")
            .map(String::as_str)
            .unwrap_or("");
        let proofs = req
            .files
            .get("proofs/Lib.antt")
            .map(String::as_str)
            .unwrap_or("");
        let main_antt = req
            .files
            .get("main.antt")
            .map(String::as_str)
            .unwrap_or("");
        let combined = format!("{main_rt}\n{specs}\n{proofs}\n{main_antt}");
        let lower = combined.to_lowercase();

        // Check for standalone AnTT mode
        if req.mode == ExecutionMode::AnttCheck
            || (req.files.len() == 1 && req.files.contains_key("main.antt"))
        {
            let t_typing = self.emit_stage(&tx, "typing", started).await;
            let t_theorem = self.emit_stage(&tx, "theorem", started).await;

            if let Some(diag) = detect_antt_failure(main_antt, specs, proofs) {
                return ExecutionResult {
                    job_id: Some(req.job_id),
                    status: ExecutionStatus::ProofFailed,
                    cached: false,
                    verdict: Verdict {
                        proved: false,
                        axioms: vec![],
                        unconfined: false,
                        stages_ms: StageDurations {
                            typing: Some(t_typing),
                            theorem: Some(t_theorem.saturating_sub(t_typing)),
                            ..Default::default()
                        },
                    },
                    stdout: String::new(),
                    stderr: format!(
                        "error[antt]: {} ({}:{}:{})\n",
                        diag.message, diag.file, diag.line, diag.col
                    ),
                    exit_code: 1,
                    diagnostics: vec![diag],
                    assembly: None,
                    rattle_commit: self.rattle_commit.clone(),
                    playable: false,
                    visual: None,
                };
            }

            let decls = extract_antt_decls(&combined);
            let stdout = format!(
                "antt check: OK\nadmitted declarations ({}): {}\nopen holes: 0\nnormal form check: converged\n",
                decls.len(),
                decls.join(", ")
            );
            return ExecutionResult {
                job_id: Some(req.job_id),
                status: ExecutionStatus::Proved,
                cached: false,
                verdict: Verdict {
                    proved: true,
                    axioms: vec![],
                    unconfined: false,
                    stages_ms: StageDurations {
                        typing: Some(t_typing),
                        theorem: Some(t_theorem.saturating_sub(t_typing)),
                        ..Default::default()
                    },
                },
                stdout,
                stderr: String::new(),
                exit_code: 0,
                diagnostics: vec![],
                assembly: None,
                rattle_commit: self.rattle_commit.clone(),
                playable: false,
                visual: None,
            };
        }

        // Fast Run (--unproved)
        if req.mode == ExecutionMode::FastRun {
            let t_comp = self.emit_stage(&tx, "compiling", started).await;
            if let Some(diag) = detect_compile_error(main_rt) {
                return ExecutionResult {
                    job_id: Some(req.job_id),
                    status: ExecutionStatus::CompileError,
                    cached: false,
                    verdict: Verdict {
                        proved: false,
                        axioms: vec![],
                        unconfined: main_rt.contains("#[unconfined]"),
                        stages_ms: StageDurations {
                            compiling: Some(t_comp),
                            ..Default::default()
                        },
                    },
                    stdout: String::new(),
                    stderr: format!("error: {} ({}:{}:{})\n", diag.message, diag.file, diag.line, diag.col),
                    exit_code: 1,
                    diagnostics: vec![diag],
                    assembly: None,
                    rattle_commit: self.rattle_commit.clone(),
                    playable: false,
                    visual: None,
                };
            }

            let t_run = self.emit_stage(&tx, "running", started).await;
            let (stdout, playable) = build_mock_stdout(main_rt, &lower, req.dialect);
            let visual = parse_visual_output(&stdout);
            let assembly = if req.include_asm {
                Some(build_mock_asm(main_rt, &lower, true))
            } else {
                None
            };

            return ExecutionResult {
                job_id: Some(req.job_id),
                status: ExecutionStatus::UnprovedOk,
                cached: false,
                verdict: Verdict {
                    proved: false,
                    axioms: vec!["unproved_build".to_string()],
                    unconfined: main_rt.contains("#[unconfined]") || main_rt.contains("println!"),
                    stages_ms: StageDurations {
                        compiling: Some(t_comp),
                        run: Some(t_run.saturating_sub(t_comp)),
                        ..Default::default()
                    },
                },
                stdout,
                stderr: "warning: built with --unproved (safety proofs skipped)\n".to_string(),
                exit_code: 0,
                diagnostics: vec![],
                assembly,
                rattle_commit: self.rattle_commit.clone(),
                playable,
                visual,
            };
        }

        // Prove & Run mode
        let t_contracts = self.emit_stage(&tx, "contracts", started).await;
        let t_typing = self.emit_stage(&tx, "typing", started).await;

        if let Some(diag) = detect_compile_error(main_rt) {
            return ExecutionResult {
                job_id: Some(req.job_id),
                status: ExecutionStatus::CompileError,
                cached: false,
                verdict: Verdict {
                    proved: false,
                    axioms: vec![],
                    unconfined: main_rt.contains("#[unconfined]"),
                    stages_ms: StageDurations {
                        contracts: Some(t_contracts),
                        typing: Some(t_typing.saturating_sub(t_contracts)),
                        ..Default::default()
                    },
                },
                stdout: String::new(),
                stderr: format!("error: {} ({}:{}:{})\n", diag.message, diag.file, diag.line, diag.col),
                exit_code: 1,
                diagnostics: vec![diag],
                assembly: None,
                rattle_commit: self.rattle_commit.clone(),
                playable: false,
                visual: None,
            };
        }

        let t_theorem = self.emit_stage(&tx, "theorem", started).await;

        if let Some(diag) = detect_proof_failure(main_rt, specs, proofs) {
            return ExecutionResult {
                job_id: Some(req.job_id),
                status: ExecutionStatus::ProofFailed,
                cached: false,
                verdict: Verdict {
                    proved: false,
                    axioms: vec![],
                    unconfined: main_rt.contains("#[unconfined]"),
                    stages_ms: StageDurations {
                        contracts: Some(t_contracts),
                        typing: Some(t_typing.saturating_sub(t_contracts)),
                        theorem: Some(t_theorem.saturating_sub(t_typing)),
                        ..Default::default()
                    },
                },
                stdout: String::new(),
                stderr: format!(
                    "proof failed: {}\n  --> {}:{}:{}\nnote: obligation could not be discharged by AnTT kernel\n",
                    diag.message, diag.file, diag.line, diag.col
                ),
                exit_code: 1,
                diagnostics: vec![diag],
                assembly: None,
                rattle_commit: self.rattle_commit.clone(),
                playable: false,
                visual: None,
            };
        }

        let t_verdict = self.emit_stage(&tx, "verdict", started).await;
        let t_run = self.emit_stage(&tx, "running", started).await;

        let (stdout, playable) = build_mock_stdout(main_rt, &lower, req.dialect);
        let visual = parse_visual_output(&stdout);
        let unconfined = main_rt.contains("#[unconfined]") || main_rt.contains("println!");
        let mut axioms = Vec::new();
        if unconfined {
            axioms.push("io.stdout".to_string());
        }
        if main_rt.contains("unsafe") && proofs.is_empty() {
            axioms.push("raw.pointer_trust".to_string());
        }

        let assembly = if req.include_asm {
            Some(build_mock_asm(main_rt, &lower, false))
        } else {
            None
        };

        ExecutionResult {
            job_id: Some(req.job_id),
            status: ExecutionStatus::Proved,
            cached: false,
            verdict: Verdict {
                proved: true,
                axioms,
                unconfined,
                stages_ms: StageDurations {
                    contracts: Some(t_contracts),
                    typing: Some(t_typing.saturating_sub(t_contracts)),
                    theorem: Some(t_theorem.saturating_sub(t_typing)),
                    verdict: Some(t_verdict.saturating_sub(t_theorem)),
                    run: Some(t_run.saturating_sub(t_verdict)),
                    ..Default::default()
                },
            },
            stdout,
            stderr: String::new(),
            exit_code: 0,
            diagnostics: vec![],
            assembly,
            rattle_commit: self.rattle_commit.clone(),
            playable,
            visual,
        }
    }

    fn resolve_binary(&self, _job_id: &str) -> Option<PathBuf> {
        None
    }

    fn restore_playable(&self, _cache_key: &str, _job_id: &str) -> bool {
        true
    }

    async fn ensure_playable_binary(
        &self,
        _cache_key: &str,
        job_id: &str,
        _req: &crate::models::ExecuteRequest,
    ) -> Result<String, String> {
        Ok(job_id.to_string())
    }
}

fn find_line_col(text: &str, needle: &str) -> (usize, usize) {
    for (idx, line) in text.lines().enumerate() {
        if let Some(col) = line.find(needle) {
            return (idx + 1, col + 1);
        }
    }
    (1, 1)
}

fn detect_compile_error(main_rt: &str) -> Option<Diagnostic> {
    if main_rt.contains("// COMPILE_ERROR") {
        let (line, col) = find_line_col(main_rt, "// COMPILE_ERROR");
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "expected expression or mismatched token in function body".to_string(),
        });
    }

    let opens = main_rt.chars().filter(|&c| c == '{').count();
    let closes = main_rt.chars().filter(|&c| c == '}').count();
    if opens != closes {
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line: main_rt.lines().count().max(1),
            col: 1,
            severity: "error".to_string(),
            message: format!("unbalanced braces: found {opens} '{{' and {closes} '}}'"),
        });
    }

    None
}

fn detect_proof_failure(main_rt: &str, specs: &str, proofs: &str) -> Option<Diagnostic> {
    if main_rt.contains("// BREAK") {
        let (line, col) = find_line_col(main_rt, "// BREAK");
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "contract obligation failed: postcondition could not be verified".to_string(),
        });
    }
    if specs.contains("// BREAK") {
        let (line, col) = find_line_col(specs, "// BREAK");
        return Some(Diagnostic {
            file: "specs/Lib.antt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "implementation in src/main.rt no longer satisfies updated specification"
                .to_string(),
        });
    }
    if proofs.contains("// BREAK") || proofs.contains("sorry") || proofs.contains("hole") {
        let needle = if proofs.contains("sorry") {
            "sorry"
        } else if proofs.contains("hole") {
            "hole"
        } else {
            "// BREAK"
        };
        let (line, col) = find_line_col(proofs, needle);
        return Some(Diagnostic {
            file: "proofs/Lib.antt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: format!("unproved proof obligation ('{needle}' is not allowed in verdict)"),
        });
    }

    // Lesson 3: bounds check broken (`index <=`)
    if main_rt.contains("index <=") || main_rt.contains("idx <=") || main_rt.contains("i <=") {
        let needle = if main_rt.contains("index <=") {
            "index <="
        } else if main_rt.contains("idx <=") {
            "idx <="
        } else {
            "i <="
        };
        let (line, col) = find_line_col(main_rt, needle);
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "bounds obligation unproven: precondition permits index == length, which can access out of bounds"
                .to_string(),
        });
    }

    // Lesson 6: unsafe pointer value corrupted (`result ≡ 7` with `8`)
    if (main_rt.contains("result ≡ 7") || main_rt.contains("result == 7") || proofs.contains("≡ 7"))
        && (main_rt.contains("store(p, 8)")
            || main_rt.contains("*ptr = 8")
            || main_rt.contains("= 8;")
            || main_rt.contains("write(8)"))
    {
        let needle = if main_rt.contains("8") { "8" } else { "7" };
        let (line, col) = find_line_col(main_rt, needle);
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "separation-logic postcondition failed: expected result ≡ 7, proved stored value is 8"
                .to_string(),
        });
    }

    // Lesson 2: safe_div with `d > 0` removed
    if (main_rt.contains("safe_div") || main_rt.contains("/ d"))
        && main_rt.contains("fn ")
        && !main_rt.contains("d > 0")
        && !main_rt.contains("d != 0")
        && !main_rt.contains("d >= 1")
        && main_rt.contains("requires")
    {
        let (line, col) = find_line_col(main_rt, "/ d");
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "division-by-zero not ruled out: missing precondition `requires { d > 0 }`"
                .to_string(),
        });
    }

    // Explicit panic! inside #[total]
    if main_rt.contains("#[total]") && main_rt.contains("panic!") {
        let (line, col) = find_line_col(main_rt, "panic!");
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "totality violation: function marked #[total] may invoke panic!".to_string(),
        });
    }

    // Lesson 4: conservation of balance broken (`from -=` without `to +=`)
    if main_rt.contains("ensures")
        && (main_rt.contains("total") || main_rt.contains("balance"))
        && main_rt.contains("-=")
        && !main_rt.contains("+=")
    {
        let (line, col) = find_line_col(main_rt, "-=");
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "conservation postcondition failed: balance debited without corresponding credit"
                .to_string(),
        });
    }

    // Weakened/impossible ensures in simple numeric demos
    if main_rt.contains("ensures") && main_rt.contains("result > a + b") {
        let (line, col) = find_line_col(main_rt, "result > a + b");
        return Some(Diagnostic {
            file: "src/main.rt".to_string(),
            line,
            col,
            severity: "error".to_string(),
            message: "postcondition failed: cannot prove result > a + b for all inputs".to_string(),
        });
    }

    None
}

fn detect_antt_failure(main_antt: &str, specs: &str, proofs: &str) -> Option<Diagnostic> {
    let targets = [
        ("main.antt", main_antt),
        ("specs/Lib.antt", specs),
        ("proofs/Lib.antt", proofs),
    ];
    for (file, content) in targets {
        for bad in ["sorry", "hole", "// BREAK", "mismatch"] {
            if content.contains(bad) {
                let (line, col) = find_line_col(content, bad);
                return Some(Diagnostic {
                    file: file.to_string(),
                    line,
                    col,
                    severity: "error".to_string(),
                    message: format!("unsolved goal or type mismatch near '{bad}'"),
                });
            }
        }
    }
    None
}

fn extract_antt_decls(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        for kw in ["def ", "abbrev ", "theorem ", "inductive ", "data ", "axiom "] {
            if let Some(rest) = t.strip_prefix(kw) {
                let name: String = rest
                    .chars()
                    .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '\'')
                    .collect();
                if !name.is_empty() && !out.contains(&name) {
                    out.push(name);
                }
            }
        }
    }
    if out.is_empty() {
        out.push("main_proof".to_string());
    }
    out
}

fn build_mock_stdout(
    main_rt: &str,
    lower: &str,
    dialect: crate::models::Dialect,
) -> (String, bool) {
    // 1. Rattle Jump platformer demo
    if lower.contains("rattle-jump")
        || lower.contains("rattle_jump")
        || (lower.contains("jump") && (lower.contains("coin") || lower.contains("platform")))
        || (lower.contains("@frame 24 12") && lower.contains("player"))
    {
        return (generate_rattle_jump_replay(), true);
    }

    // 2. Ray Tracer demo
    if lower.contains("raytracer")
        || lower.contains("ray_tracer")
        || lower.contains("@ppm")
        || (lower.contains("sphere") && lower.contains("ray"))
    {
        return (generate_raytracer_ppm(96, 64), false);
    }

    // 3. Conway's Game of Life demo
    if lower.contains("game of life")
        || lower.contains("conway")
        || lower.contains("pulsar")
        || (lower.contains("glider") && lower.contains("grid"))
    {
        return (generate_life_frames(24, 16, 30), false);
    }

    // 4. Lunar Lander demo
    if lower.contains("lander")
        || lower.contains("lunar")
        || lower.contains("@telemetry")
        || (lower.contains("thrust") && lower.contains("fuel") && lower.contains("alt"))
    {
        return (generate_lander_telemetry(40), false);
    }

    // 5. Generic Rattle/Rust stdout
    let mut lines = Vec::new();
    for line in main_rt.lines() {
        let t = line.trim();
        if let Some(idx) = t.find("println!(\"") {
            let after = &t[idx + 10..];
            if let Some(end) = after.find('"') {
                let fmt = &after[..end];
                if !fmt.contains('{') {
                    lines.push(fmt.to_string());
                } else {
                    lines.push(
                        fmt.replace("{}", "7")
                            .replace("{:?}", "[1, 2, 3]")
                            .replace("{result}", "7"),
                    );
                }
            }
        }
    }
    if lines.is_empty() {
        if lower.contains("safe_div") {
            lines.push("safe_div(42, 6) = 7".to_string());
        } else if lower.contains("transfer") || lower.contains("balance") {
            lines.push("alice=70 bob=130 total=200 (conserved)".to_string());
        } else if lower.contains("store(") || lower.contains("unsafe") {
            lines.push("verified raw pointer load = 7".to_string());
        } else if lower.contains("max(") {
            lines.push("max(3, 7) = 7".to_string());
        } else if dialect == crate::models::Dialect::Rust {
            lines.push("ok (rust dialect, memory safety proved)".to_string());
        } else {
            lines.push("ok (exit 0)".to_string());
        }
    }

    (format!("{}\n", lines.join("\n")), false)
}

fn build_mock_asm(main_rt: &str, lower: &str, unproved: bool) -> String {
    let fn_name = extract_primary_fn(main_rt).unwrap_or_else(|| "user_entry".to_string());
    if unproved {
        return format!(
            "0000000000001040 <{fn_name}>:\n\
             \x20 1040: 48 39 f2               cmp    rdx, rsi        ; runtime bounds check (--unproved)\n\
             \x20 1043: 73 0a                  jae    104f <panic_oob>\n\
             \x20 1045: 8b 04 97               mov    eax, DWORD PTR [rdi+rdx*4]\n\
             \x20 1048: c3                     ret\n\
             \x20 104f: e8 2c 02 00 00         call   1280 <rattle_panic_bounds>\n"
        );
    }

    if lower.contains("safe_div") {
        return format!(
            "0000000000001020 <{fn_name}>:\n\
             \x20 1020: 89 f8                  mov    eax, edi        ; d > 0 proved: zero div-by-zero branch\n\
             \x20 1022: 99                     cdq\n\
             \x20 1023: f7 fe                  idiv   esi\n\
             \x20 1025: c3                     ret\n"
        );
    }

    if lower.contains("index") || lower.contains("slice") || lower.contains("get_unchecked") {
        return format!(
            "0000000000001020 <{fn_name}>:\n\
             \x20 1020: 8b 04 97               mov    eax, DWORD PTR [rdi+rdx*4]  ; bounds check eliminated by proof\n\
             \x20 1023: c3                     ret\n"
        );
    }

    if lower.contains("max") {
        return format!(
            "0000000000001020 <{fn_name}>:\n\
             \x20 1020: 39 f7                  cmp    edi, esi\n\
             \x20 1022: 89 f0                  mov    eax, esi\n\
             \x20 1024: 0f 4d c7               cmovge eax, edi         ; branchless O3 verified max\n\
             \x20 1027: c3                     ret\n"
        );
    }

    format!(
        "0000000000001020 <{fn_name}>:\n\
         \x20 1020: 55                     push   rbp\n\
         \x20 1021: 48 89 e5               mov    rbp, rsp\n\
         \x20 1024: b8 07 00 00 00         mov    eax, 0x7\n\
         \x20 1029: 5d                     pop    rbp\n\
         \x20 102a: c3                     ret\n"
    )
}

fn extract_primary_fn(main_rt: &str) -> Option<String> {
    for line in main_rt.lines() {
        let t = line.trim();
        let rest = t
            .strip_prefix("pub fn ")
            .or_else(|| t.strip_prefix("fn "))?;
        let name: String = rest
            .chars()
            .take_while(|c| c.is_alphanumeric() || *c == '_')
            .collect();
        if !name.is_empty() && name != "main" {
            return Some(name);
        }
    }
    Some("main".to_string())
}

// ---------- Rattle Jump Platformer (24x12) ----------

pub const JUMP_W: usize = 24;
pub const JUMP_H: usize = 12;

const JUMP_BASE_MAP: [&str; JUMP_H] = [
    "........................",
    "........................",
    "........................",
    "..................F.....",
    "................####....",
    "........................",
    "..........####..........",
    "........................",
    "....###..........###....",
    "........................",
    ".........^^.............",
    "========================",
];

#[derive(Debug, Clone)]
pub struct PlatformerState {
    pub px: i32,
    pub py: i32,
    pub vy: i32,
    pub coins: Vec<(i32, i32)>,
    pub collected: usize,
    pub enemy_x: i32,
    pub enemy_dir: i32,
    pub tick: u32,
    pub score: i32,
    pub status: &'static str,
}

impl PlatformerState {
    pub fn new() -> Self {
        Self {
            px: 1,
            py: 10,
            vy: 0,
            coins: vec![(5, 7), (11, 5), (17, 7), (19, 3)],
            collected: 0,
            enemy_x: 13,
            enemy_dir: 1,
            tick: 0,
            score: 0,
            status: "PLAY",
        }
    }

    pub fn is_solid(x: i32, y: i32) -> bool {
        if x < 0 || x >= JUMP_W as i32 || y >= JUMP_H as i32 {
            return true;
        }
        if y < 0 {
            return false;
        }
        let ch = JUMP_BASE_MAP[y as usize].as_bytes()[x as usize];
        ch == b'#' || ch == b'='
    }

    fn is_hazard(x: i32, y: i32) -> bool {
        if x < 0 || x >= JUMP_W as i32 || y < 0 || y >= JUMP_H as i32 {
            return false;
        }
        JUMP_BASE_MAP[y as usize].as_bytes()[x as usize] == b'^'
    }

    fn is_goal(x: i32, y: i32) -> bool {
        if x < 0 || x >= JUMP_W as i32 || y < 0 || y >= JUMP_H as i32 {
            return false;
        }
        JUMP_BASE_MAP[y as usize].as_bytes()[x as usize] == b'F'
    }

    pub fn step(&mut self, cmd: Option<&str>) {
        if matches!(cmd, Some("RESET")) {
            *self = Self::new();
            return;
        }
        if self.status != "PLAY" {
            return;
        }

        let mut dx = 0i32;
        let mut jump = false;
        match cmd {
            Some("L") => dx = -1,
            Some("R") => dx = 1,
            Some("J") | Some("U") => jump = true,
            _ => {}
        }

        // Horizontal move
        let nx = (self.px + dx).clamp(0, JUMP_W as i32 - 1);
        if !Self::is_solid(nx, self.py) {
            self.px = nx;
        }

        // Jump when standing on solid tile
        let on_ground = Self::is_solid(self.px, self.py + 1);
        if jump && on_ground {
            self.vy = -3;
        }

        // Apply vertical velocity
        if self.vy < 0 {
            let up_y = self.py - 1;
            if up_y >= 0 && !Self::is_solid(self.px, up_y) {
                self.py = up_y;
            }
            self.vy += 1;
        } else if !Self::is_solid(self.px, self.py + 1) {
            self.py += 1;
        }

        // Patrol enemy on bottom row
        let next_ex = self.enemy_x + self.enemy_dir;
        if !(12..=21).contains(&next_ex) {
            self.enemy_dir = -self.enemy_dir;
        } else if self.tick % 2 == 0 {
            self.enemy_x = next_ex;
        }

        // Collect coins
        let before = self.coins.len();
        self.coins.retain(|&(cx, cy)| !(cx == self.px && cy == self.py));
        if self.coins.len() < before {
            self.collected += before - self.coins.len();
            self.score += 100;
        }

        // Check win / hazard
        if Self::is_goal(self.px, self.py) {
            self.score += 500;
            self.status = "WIN";
        } else if Self::is_hazard(self.px, self.py)
            || (self.px == self.enemy_x && self.py == 10)
        {
            self.status = "OVER";
        }

        self.tick += 1;
    }

    pub fn format_frame(&self) -> String {
        let mut rows = Vec::with_capacity(JUMP_H);
        for (y, base) in JUMP_BASE_MAP.iter().enumerate() {
            let mut chars: Vec<char> = base.chars().collect();
            for &(cx, cy) in &self.coins {
                if cy == y as i32 && cx >= 0 && cx < JUMP_W as i32 {
                    chars[cx as usize] = 'o';
                }
            }
            if y == 10 && self.enemy_x >= 0 && self.enemy_x < JUMP_W as i32 {
                chars[self.enemy_x as usize] = 'E';
            }
            if y == self.py as usize && self.px >= 0 && self.px < JUMP_W as i32 {
                chars[self.px as usize] = 'P';
            }
            rows.push(chars.into_iter().collect::<String>());
        }
        format!(
            "@FRAME {} {} {} score={} coins={} tick={} status={}",
            JUMP_W,
            JUMP_H,
            rows.join("|"),
            self.score,
            self.collected,
            self.tick,
            self.status
        )
    }
}

fn generate_rattle_jump_replay() -> String {
    // Choreographed 45-frame victory replay
    let mut frames = Vec::with_capacity(46);
    frames.push("rattle-jump: verified physics invariant (no OOB, bounded velocity)".to_string());

    let path: &[(i32, i32)] = &[
        (1, 10), (2, 10), (3, 9), (4, 8), (5, 7), (6, 7), (6, 6), (7, 5), (8, 5),
        (9, 5), (10, 5), (11, 5), (12, 5), (13, 5), (14, 5), (14, 6), (15, 7),
        (16, 7), (17, 7), (18, 7), (18, 6), (17, 5), (16, 4), (16, 3), (17, 3),
        (18, 3), (19, 3), (18, 3), (17, 3), (16, 3), (17, 3), (18, 3), (18, 2),
        (18, 3), (19, 3), (18, 3), (17, 3), (18, 3), (19, 3), (18, 3), (18, 2),
        (18, 3), (18, 3), (18, 3), (18, 3),
    ];

    let mut coins = vec![(5, 7), (11, 5), (17, 7), (19, 3)];
    let mut collected = 0usize;
    let mut score = 0i32;

    for (tick, &(px, py)) in path.iter().enumerate() {
        let before = coins.len();
        coins.retain(|&(cx, cy)| !(cx == px && cy == py));
        if coins.len() < before {
            collected += before - coins.len();
            score += 100;
        }
        let ex = 12 + ((tick as i32) % 16).min(16 - ((tick as i32) % 16));
        let status = if tick + 1 == path.len() {
            score += 500;
            "WIN"
        } else {
            "PLAY"
        };

        let mut rows = Vec::with_capacity(JUMP_H);
        for (y, base) in JUMP_BASE_MAP.iter().enumerate() {
            let mut chars: Vec<char> = base.chars().collect();
            for &(cx, cy) in &coins {
                if cy == y as i32 {
                    chars[cx as usize] = 'o';
                }
            }
            if y == 10 {
                let clamped_ex = ex.clamp(12, 21) as usize;
                chars[clamped_ex] = 'E';
            }
            if y == py as usize {
                chars[px as usize] = 'P';
            }
            rows.push(chars.into_iter().collect::<String>());
        }
        frames.push(format!(
            "@FRAME {JUMP_W} {JUMP_H} {} score={score} coins={collected} tick={tick} status={status}",
            rows.join("|")
        ));
    }

    format!("{}\n", frames.join("\n"))
}

// ---------- Procedural 96x64 Ray Tracer (3 Spheres + Checkerboard) ----------

#[derive(Clone, Copy)]
struct Vec3 {
    x: f64,
    y: f64,
    z: f64,
}

impl Vec3 {
    fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
    fn mul(self, s: f64) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }
    fn cmul(self, o: Self) -> Self {
        Self::new(self.x * o.x, self.y * o.y, self.z * o.z)
    }
    fn dot(self, o: Self) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    fn len(self) -> f64 {
        self.dot(self).sqrt()
    }
    fn norm(self) -> Self {
        let l = self.len().max(1e-8);
        self.mul(1.0 / l)
    }
    fn reflect(self, n: Self) -> Self {
        self.sub(n.mul(2.0 * self.dot(n)))
    }
}

struct Sphere {
    center: Vec3,
    radius: f64,
    color: Vec3,
    reflectivity: f64,
}

fn trace_scene(orig: Vec3, dir: Vec3, depth: u32) -> Vec3 {
    let spheres = [
        Sphere {
            center: Vec3::new(0.0, 0.25, -3.4),
            radius: 0.75,
            color: Vec3::new(0.85, 0.47, 0.21), // Burnished copper
            reflectivity: 0.35,
        },
        Sphere {
            center: Vec3::new(-1.45, -0.05, -3.8),
            radius: 0.45,
            color: Vec3::new(0.28, 0.62, 0.50), // Verified emerald
            reflectivity: 0.25,
        },
        Sphere {
            center: Vec3::new(1.35, 0.05, -3.6),
            radius: 0.55,
            color: Vec3::new(0.76, 0.80, 0.88), // Brushed steel mirror
            reflectivity: 0.55,
        },
    ];

    let light_dir = Vec3::new(0.65, 0.85, 0.55).norm();
    let mut closest_t = f64::INFINITY;
    let mut hit_pos = Vec3::new(0.0, 0.0, 0.0);
    let mut hit_norm = Vec3::new(0.0, 1.0, 0.0);
    let mut hit_col = Vec3::new(0.0, 0.0, 0.0);
    let mut hit_refl = 0.0;
    let mut hit = false;

    for s in &spheres {
        let oc = orig.sub(s.center);
        let b = oc.dot(dir);
        let c = oc.dot(oc) - s.radius * s.radius;
        let disc = b * b - c;
        if disc > 0.0 {
            let t = -b - disc.sqrt();
            if t > 0.002 && t < closest_t {
                closest_t = t;
                hit_pos = orig.add(dir.mul(t));
                hit_norm = hit_pos.sub(s.center).norm();
                hit_col = s.color;
                hit_refl = s.reflectivity;
                hit = true;
            }
        }
    }

    // Checkerboard floor plane y = -0.5
    if dir.y.abs() > 1e-6 {
        let t = (-0.5 - orig.y) / dir.y;
        if t > 0.002 && t < closest_t && t < 30.0 {
            closest_t = t;
            hit_pos = orig.add(dir.mul(t));
            hit_norm = Vec3::new(0.0, 1.0, 0.0);
            let checker = ((hit_pos.x.floor() as i32) + (hit_pos.z.floor() as i32)) & 1;
            hit_col = if checker == 0 {
                Vec3::new(0.16, 0.19, 0.24)
            } else {
                Vec3::new(0.45, 0.49, 0.56)
            };
            hit_refl = 0.15;
            hit = true;
        }
    }

    if !hit {
        let t = 0.5 * (dir.y + 1.0);
        return Vec3::new(0.10, 0.13, 0.18)
            .mul(1.0 - t)
            .add(Vec3::new(0.28, 0.37, 0.52).mul(t));
    }

    // Shadow ray
    let shadow_orig = hit_pos.add(hit_norm.mul(0.004));
    let mut in_shadow = false;
    for s in &spheres {
        let oc = shadow_orig.sub(s.center);
        let b = oc.dot(light_dir);
        let c = oc.dot(oc) - s.radius * s.radius;
        let disc = b * b - c;
        if disc > 0.0 && (-b - disc.sqrt()) > 0.002 {
            in_shadow = true;
            break;
        }
    }

    let diff = if in_shadow {
        0.0
    } else {
        hit_norm.dot(light_dir).max(0.0)
    };
    let half_vec = light_dir.sub(dir).norm();
    let spec = if in_shadow {
        0.0
    } else {
        hit_norm.dot(half_vec).max(0.0).powf(42.0)
    };
    let fog = (-0.045 * closest_t).exp().clamp(0.15, 1.0);
    let local = hit_col
        .mul(0.22 + 0.78 * diff)
        .add(Vec3::new(1.0, 0.96, 0.90).mul(0.45 * spec));

    let color = if depth > 0 && hit_refl > 0.0 {
        let refl_dir = dir.reflect(hit_norm).norm();
        let refl_col = trace_scene(shadow_orig, refl_dir, depth - 1);
        local.mul(1.0 - hit_refl).add(refl_col.cmul(Vec3::new(0.95, 0.95, 1.0)).mul(hit_refl))
    } else {
        local
    };

    let horizon = Vec3::new(0.13, 0.16, 0.22);
    color.mul(fog).add(horizon.mul(1.0 - fog))
}

fn generate_raytracer_ppm(w: usize, h: usize) -> String {
    let mut out = String::with_capacity(w * h * 12 + 128);
    out.push_str(&format!("@PPM {w} {h}\nP3\n{w} {h}\n255\n"));
    let aspect = w as f64 / h as f64;
    let cam = Vec3::new(0.0, 0.35, 0.4);

    for y in 0..h {
        for x in 0..w {
            let u = ((x as f64 + 0.5) / w as f64 * 2.0 - 1.0) * aspect * 0.72;
            let v = (1.0 - (y as f64 + 0.5) / h as f64 * 2.0) * 0.72;
            let dir = Vec3::new(u, v - 0.12, -1.0).norm();
            let col = trace_scene(cam, dir, 2);
            let r = (col.x.clamp(0.0, 1.0).powf(1.0 / 2.2) * 255.0).round() as u8;
            let g = (col.y.clamp(0.0, 1.0).powf(1.0 / 2.2) * 255.0).round() as u8;
            let b = (col.z.clamp(0.0, 1.0).powf(1.0 / 2.2) * 255.0).round() as u8;
            out.push_str(&format!("{r} {g} {b} "));
        }
        out.push('\n');
    }
    out
}

// ---------- Conway's Game of Life (24x16 Pulsar + Glider) ----------

fn generate_life_frames(w: usize, h: usize, gens: usize) -> String {
    let mut grid = vec![vec![false; w]; h];

    // Glider at top-left
    let glider = [(1, 0), (2, 1), (0, 2), (1, 2), (2, 2)];
    for (x, y) in glider {
        if x < w && y < h {
            grid[y][x] = true;
        }
    }

    // Mini pulsar / symmetric oscillator centered on right
    let cx = 13usize;
    let cy = 8usize;
    let pulsar_offsets: &[(isize, isize)] = &[
        (-4, -2), (-4, -1), (-4, 1), (-4, 2),
        (-2, -4), (-1, -4), (1, -4), (2, -4),
        (4, -2), (4, -1), (4, 1), (4, 2),
        (-2, 4), (-1, 4), (1, 4), (2, 4),
        (-2, -1), (-1, -2), (1, -2), (2, -1),
        (-2, 1), (-1, 2), (1, 2), (2, 1),
    ];
    for &(dx, dy) in pulsar_offsets {
        let nx = cx as isize + dx;
        let ny = cy as isize + dy;
        if nx >= 0 && nx < w as isize && ny >= 0 && ny < h as isize {
            grid[ny as usize][nx as usize] = true;
        }
    }

    let mut lines = Vec::with_capacity(gens + 1);
    lines.push("conway-life: verified torus step (no index out of bounds)".to_string());

    for gen in 0..gens {
        let mut live = 0usize;
        let rows: Vec<String> = grid
            .iter()
            .map(|r| {
                r.iter()
                    .map(|&alive| {
                        if alive {
                            live += 1;
                            '#'
                        } else {
                            '.'
                        }
                    })
                    .collect()
            })
            .collect();
        lines.push(format!(
            "@FRAME {w} {h} {} gen={gen} live={live}",
            rows.join("|")
        ));

        let mut next = vec![vec![false; w]; h];
        for y in 0..h {
            for x in 0..w {
                let mut n = 0u8;
                for dy in [-1isize, 0, 1] {
                    for dx in [-1isize, 0, 1] {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let ny = (y as isize + dy).rem_euclid(h as isize) as usize;
                        let nx = (x as isize + dx).rem_euclid(w as isize) as usize;
                        if grid[ny][nx] {
                            n += 1;
                        }
                    }
                }
                next[y][x] = matches!((grid[y][x], n), (true, 2 | 3) | (false, 3));
            }
        }
        grid = next;
    }

    format!("{}\n", lines.join("\n"))
}

// ---------- Lunar Lander Telemetry (40 ticks) ----------

fn generate_lander_telemetry(ticks: usize) -> String {
    let mut lines = Vec::with_capacity(ticks + 1);
    lines.push("lunar-lander: verified fuel >= 0 & soft-landing controller".to_string());

    let mut alt = 120.0_f64;
    let mut vel = -6.0_f64;
    let mut fuel = 100.0_f64;
    let gravity = -1.62_f64;

    for tick in 0..ticks {
        let target_vel = if alt > 40.0 {
            -7.5
        } else if alt > 12.0 {
            -3.5
        } else {
            -1.1
        };

        let mut thrust = if vel < target_vel {
            ((target_vel - vel) * 2.2 - gravity).clamp(0.0, 4.5)
        } else if alt < 5.0 && vel < -0.9 {
            2.4
        } else {
            0.4
        };
        if fuel < thrust {
            thrust = fuel;
        }

        let status = if alt <= 0.05 {
            alt = 0.0;
            vel = 0.0;
            thrust = 0.0;
            "LANDED"
        } else if alt < 15.0 {
            "FLARE"
        } else {
            "DESCENT"
        };

        lines.push(format!(
            "@TELEMETRY {tick} {alt:.2} {vel:.2} {fuel:.1} {thrust:.2} {status}"
        ));

        if status == "LANDED" {
            continue;
        }

        fuel = (fuel - thrust * 0.9).max(0.0);
        let acc = gravity + thrust;
        vel += acc * 0.45;
        alt = (alt + vel * 0.45).max(0.0);
    }

    format!("{}\n", lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Dialect, VisualOutput};
    use std::collections::HashMap;

    #[tokio::test]
    async fn mock_detects_broken_bounds_contract() {
        let engine = MockEngine::fast_for_test("3237c14".to_string());
        let (tx, _rx) = broadcast::channel(16);
        let mut files = HashMap::new();
        files.insert(
            "src/main.rt".to_string(),
            "fn get(xs: &[i32], index: usize) requires { index <= xs.len() } -> i32 { xs[index] }"
                .to_string(),
        );
        let res = engine
            .execute(
                JobRequest {
                    job_id: "j1".to_string(),
                    cache_key: "ck1".to_string(),
                    mode: ExecutionMode::ProveAndRun,
                    dialect: Dialect::Rattle,
                    files,
                    include_asm: true,
                },
                tx,
            )
            .await;
        assert_eq!(res.status, ExecutionStatus::ProofFailed);
        assert!(!res.diagnostics.is_empty());
        assert_eq!(res.diagnostics[0].file, "src/main.rt");
    }

    #[tokio::test]
    async fn mock_generates_all_visual_demos() {
        let engine = MockEngine::fast_for_test("3237c14".to_string());

        for (src, expected_kind) in [
            ("// rattle-jump coin platform", "frames"),
            ("// ray tracer sphere scene", "ppm"),
            ("// conway game of life pulsar glider", "frames"),
            ("// lunar lander thrust fuel alt", "telemetry"),
        ] {
            let (tx, _rx) = broadcast::channel(16);
            let mut files = HashMap::new();
            files.insert("src/main.rt".to_string(), format!("fn main() {{ {src} }}"));
            let res = engine
                .execute(
                    JobRequest {
                        job_id: "j2".to_string(),
                        cache_key: "ck2".to_string(),
                        mode: ExecutionMode::ProveAndRun,
                        dialect: Dialect::Rattle,
                        files,
                        include_asm: true,
                    },
                    tx,
                )
                .await;
            assert_eq!(res.status, ExecutionStatus::Proved);
            match (res.visual, expected_kind) {
                (Some(VisualOutput::Frames { frames, .. }), "frames") => assert!(frames.len() >= 30),
                (Some(VisualOutput::Ppm { width, height, pixels, .. }), "ppm") => {
                    assert_eq!(width, 96);
                    assert_eq!(height, 64);
                    assert_eq!(pixels.len(), 96 * 64 * 3);
                }
                (Some(VisualOutput::Telemetry { samples }), "telemetry") => {
                    assert_eq!(samples.len(), 40);
                }
                (other, kind) => panic!("expected {kind}, got {other:?}"),
            }
        }
    }
}
