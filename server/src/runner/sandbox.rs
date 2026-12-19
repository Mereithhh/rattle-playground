use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use tempfile::TempDir;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};
use tokio::sync::broadcast;

use crate::models::{
    Diagnostic, ExecutionMode, ExecutionResult, ExecutionStatus, StageDurations, StageEvent,
    Verdict,
};
use crate::runner::{BinStore, ExecutionEngine, JobEvent, JobRequest};
use crate::visual::parse_visual_output;

const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const PROOF_TIMEOUT_SECS: u64 = 45;
const FAST_COMPILE_TIMEOUT_SECS: u64 = 10;
const ANTT_TIMEOUT_SECS: u64 = 10;
const RUN_TIMEOUT_SECS: u64 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SandboxTool {
    Nsjail,
    Bwrap,
}

impl SandboxTool {
    pub fn detect() -> Option<Self> {
        if find_in_path("nsjail").is_some() {
            Some(Self::Nsjail)
        } else if find_in_path("bwrap").is_some() {
            Some(Self::Bwrap)
        } else {
            None
        }
    }

    pub fn name(&self) -> &'static str {
        match self {
            Self::Nsjail => "nsjail",
            Self::Bwrap => "bwrap",
        }
    }
}

fn find_in_path(bin: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[derive(Clone)]
pub struct RealSandboxEngine {
    rattle_ro_dir: PathBuf,
    rattle_commit: String,
    bin_store: BinStore,
    tool: Option<SandboxTool>,
}

impl RealSandboxEngine {
    pub fn new(rattle_ro_dir: PathBuf, rattle_commit: String, bin_store: BinStore) -> Self {
        let tool = SandboxTool::detect();
        if let Some(t) = tool {
            tracing::info!(tool = t.name(), ro_dir = ?rattle_ro_dir, "real sandbox engine ready");
        } else {
            tracing::warn!(
                "neither nsjail nor bwrap found on PATH; real sandbox executions will return configuration error"
            );
        }
        Self {
            rattle_ro_dir,
            rattle_commit,
            bin_store,
            tool,
        }
    }

    fn emit_stage(&self, tx: &broadcast::Sender<JobEvent>, stage: &str, started: Instant) -> u64 {
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let _ = tx.send(JobEvent::Stage(StageEvent {
            stage: stage.to_string(),
            elapsed_ms,
        }));
        elapsed_ms
    }

    fn stage_workspace(&self, req: &JobRequest) -> Result<TempDir, String> {
        let tmp = tempfile::Builder::new()
            .prefix(&format!("rattle-job-{}-", req.job_id))
            .tempdir()
            .map_err(|e| format!("failed to create ephemeral workspace: {e}"))?;

        for (rel, content) in &req.files {
            let full = tmp.path().join(rel);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create dir {:?}: {e}", parent))?;
            }
            std::fs::write(&full, content.as_bytes())
                .map_err(|e| format!("failed to write {:?}: {e}", full))?;
        }

        // Write minimal fixed manifest matching validated files only.
        let dialect = req.dialect.as_str();
        let manifest = format!(
            "[package]\nname = \"playground_job\"\nversion = \"0.1.0\"\ndialect = \"{dialect}\"\n"
        );
        std::fs::write(tmp.path().join("rattle.toml"), manifest)
            .map_err(|e| format!("failed to write manifest: {e}"))?;

        Ok(tmp)
    }

    fn build_sandbox_cmd(
        &self,
        tool: SandboxTool,
        work_dir: &Path,
        mem_mb: u64,
        pids_max: u64,
        time_limit_secs: u64,
        mount_ro_toolchain: bool,
        inner_cmd: &[String],
    ) -> Command {
        let mut cmd = match tool {
            SandboxTool::Nsjail => {
                let mut c = Command::new("nsjail");
                c.args([
                    "--mode",
                    "o",
                    "--quiet",
                    "--disable_proc",
                    "--user",
                    "65534",
                    "--group",
                    "65534",
                    "--hostname",
                    "rattle-sb",
                    "--cwd",
                    "/work",
                    "--time_limit",
                    &time_limit_secs.to_string(),
                    "--rlimit_as",
                    &mem_mb.to_string(),
                    "--rlimit_fsize",
                    "64",
                    "--rlimit_nofile",
                    "64",
                    "--rlimit_nproc",
                    &pids_max.to_string(),
                    "--bindmount",
                    &format!("{}:/work", work_dir.display()),
                    "--tmpfsmount",
                    "/tmp",
                    "--mount",
                    "none:/dev:tmpfs:size=1048576",
                    "--bindmount_ro",
                    "/dev/null:/dev/null",
                ]);
                if mount_ro_toolchain {
                    c.args([
                        "--bindmount_ro",
                        &format!("{}:/opt/rattle-ro", self.rattle_ro_dir.display()),
                        "--bindmount_ro",
                        "/usr:/usr",
                        "--bindmount_ro",
                        "/lib:/lib",
                        "--env",
                        "PATH=/opt/rattle-ro/bin:/usr/bin:/bin",
                        "--env",
                        "RATTLE_STDLIB=/opt/rattle-ro/stdlib",
                        "--env",
                        "HOME=/tmp",
                        "--env",
                        "TMPDIR=/tmp",
                    ]);
                    if Path::new("/lib64").exists() {
                        c.args(["--bindmount_ro", "/lib64:/lib64"]);
                    }
                }
                c.arg("--");
                c.args(inner_cmd);
                c
            }
            SandboxTool::Bwrap => {
                let mut c = Command::new("bwrap");
                c.args([
                    "--unshare-all",
                    "--die-with-parent",
                    "--new-session",
                    "--uid",
                    "65534",
                    "--gid",
                    "65534",
                    "--hostname",
                    "rattle-sb",
                    "--chdir",
                    "/work",
                    "--bind",
                    &work_dir.display().to_string(),
                    "/work",
                    "--tmpfs",
                    "/tmp",
                    "--dev",
                    "/dev",
                    "--clearenv",
                    "--setenv",
                    "HOME",
                    "/tmp",
                    "--setenv",
                    "TMPDIR",
                    "/tmp",
                ]);
                if mount_ro_toolchain {
                    c.args([
                        "--ro-bind",
                        &self.rattle_ro_dir.display().to_string(),
                        "/opt/rattle-ro",
                        "--ro-bind",
                        "/usr",
                        "/usr",
                        "--ro-bind",
                        "/lib",
                        "/lib",
                        "--setenv",
                        "PATH",
                        "/opt/rattle-ro/bin:/usr/bin:/bin",
                        "--setenv",
                        "RATTLE_STDLIB",
                        "/opt/rattle-ro/stdlib",
                    ]);
                    if Path::new("/lib64").exists() {
                        c.args(["--ro-bind", "/lib64", "/lib64"]);
                    }
                }
                c.arg("--");
                c.args(inner_cmd);
                c
            }
        };

        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        cmd
    }

    async fn run_sandboxed(
        &self,
        tool: SandboxTool,
        work_dir: &Path,
        mem_mb: u64,
        pids_max: u64,
        timeout_secs: u64,
        mount_ro_toolchain: bool,
        inner_cmd: &[String],
    ) -> Result<SandboxOutput, SandboxErr> {
        let mut cmd = self.build_sandbox_cmd(
            tool,
            work_dir,
            mem_mb,
            pids_max,
            timeout_secs,
            mount_ro_toolchain,
            inner_cmd,
        );

        let mut child = cmd
            .spawn()
            .map_err(|e| SandboxErr::Internal(format!("failed to spawn {}: {e}", tool.name())))?;

        let stdout_handle = child.stdout.take();
        let stderr_handle = child.stderr.take();

        let wait_fut = async {
            let out_task = tokio::spawn(read_capped(stdout_handle, MAX_OUTPUT_BYTES));
            let err_task = tokio::spawn(read_capped(stderr_handle, MAX_OUTPUT_BYTES));
            let status = child.wait().await;
            let stdout = out_task.await.unwrap_or_default();
            let stderr = err_task.await.unwrap_or_default();
            (status, stdout, stderr)
        };

        match tokio::time::timeout(Duration::from_secs(timeout_secs), wait_fut).await {
            Ok((Ok(status), stdout, stderr)) => Ok(SandboxOutput {
                exit_code: status.code().unwrap_or(-1),
                stdout,
                stderr,
            }),
            Ok((Err(e), _, _)) => Err(SandboxErr::Internal(format!("wait failed: {e}"))),
            Err(_) => {
                let _ = child.kill().await;
                Err(SandboxErr::Timeout)
            }
        }
    }

    fn extract_asm(&self, bin_path: &Path) -> Option<String> {
        let output = std::process::Command::new("objdump")
            .args(["-d", "--demangle", "--no-show-raw-insn"])
            .arg(bin_path)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let raw = String::from_utf8_lossy(&output.stdout);
        let filtered = extract_user_asm(&raw);
        if filtered.is_empty() {
            None
        } else {
            Some(filtered)
        }
    }
}

struct SandboxOutput {
    exit_code: i32,
    stdout: String,
    stderr: String,
}

enum SandboxErr {
    Timeout,
    Internal(String),
}

async fn read_capped<R: tokio::io::AsyncRead + Unpin>(
    reader: Option<R>,
    cap: usize,
) -> String {
    let Some(mut r) = reader else {
        return String::new();
    };
    let mut buf = Vec::with_capacity(cap.min(8192));
    let mut chunk = [0u8; 4096];
    let mut truncated = false;
    loop {
        match r.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                let remaining = cap.saturating_sub(buf.len());
                if remaining == 0 {
                    truncated = true;
                    break;
                }
                let take = n.min(remaining);
                buf.extend_from_slice(&chunk[..take]);
                if take < n {
                    truncated = true;
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let mut s = String::from_utf8_lossy(&buf).to_string();
    if truncated {
        s.push_str("\n...[output truncated at 64 KiB]\n");
    }
    s
}

/// Spawns a compiled binary inside the locked run-only sandbox for interactive WebSocket play.
pub fn spawn_interactive_sandbox(bin_path: &Path) -> Result<Child, String> {
    let tool = SandboxTool::detect()
        .ok_or_else(|| "neither nsjail nor bwrap found on PATH for interactive sandbox".to_string())?;
    let parent = bin_path
        .parent()
        .ok_or_else(|| "invalid binary path".to_string())?;
    let bin_name = bin_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "invalid binary filename".to_string())?;
    let in_sandbox_bin = format!("/appdir/{bin_name}");

    let mut cmd = match tool {
        SandboxTool::Nsjail => {
            let mut c = Command::new("nsjail");
            c.args([
                "--mode",
                "o",
                "--quiet",
                "--disable_proc",
                "--user",
                "65534",
                "--group",
                "65534",
                "--hostname",
                "rattle-play",
                "--cwd",
                "/appdir",
                "--time_limit",
                "60",
                "--rlimit_as",
                "64",
                "--rlimit_fsize",
                "1",
                "--rlimit_nofile",
                "16",
                "--rlimit_nproc",
                "8",
                "--bindmount_ro",
                &format!("{}:/appdir", parent.display()),
                "--tmpfsmount",
                "/tmp",
                "--mount",
                "none:/dev:tmpfs:size=1048576",
                "--bindmount_ro",
                "/dev/null:/dev/null",
                "--",
                &in_sandbox_bin,
            ]);
            c
        }
        SandboxTool::Bwrap => {
            let mut c = Command::new("bwrap");
            c.args([
                "--unshare-all",
                "--die-with-parent",
                "--new-session",
                "--uid",
                "65534",
                "--gid",
                "65534",
                "--hostname",
                "rattle-play",
                "--chdir",
                "/appdir",
                "--ro-bind",
                &parent.display().to_string(),
                "/appdir",
                "--tmpfs",
                "/tmp",
                "--dev",
                "/dev",
                "--clearenv",
                "--",
                &in_sandbox_bin,
            ]);
            c
        }
    };

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("failed to spawn interactive sandbox: {e}"))
}

#[async_trait]
impl ExecutionEngine for RealSandboxEngine {
    fn backend_name(&self) -> &'static str {
        match self.tool {
            Some(SandboxTool::Nsjail) => "nsjail",
            Some(SandboxTool::Bwrap) => "bwrap",
            None => "sandbox-missing",
        }
    }

    fn is_mock(&self) -> bool {
        false
    }

    async fn execute(&self, req: JobRequest, tx: broadcast::Sender<JobEvent>) -> ExecutionResult {
        let Some(tool) = self.tool else {
            return ExecutionResult {
                job_id: Some(req.job_id),
                status: ExecutionStatus::RuntimeError,
                cached: false,
                verdict: Verdict::default(),
                stdout: String::new(),
                stderr: "Sandbox runtime (nsjail or bwrap) is not installed on this host. Set RATTLE_MOCK=1 for local development.\n".to_string(),
                exit_code: 127,
                diagnostics: vec![],
                assembly: None,
                rattle_commit: self.rattle_commit.clone(),
                playable: false,
                visual: None,
            };
        };

        let work = match self.stage_workspace(&req) {
            Ok(w) => w,
            Err(e) => {
                return ExecutionResult {
                    job_id: Some(req.job_id),
                    status: ExecutionStatus::RuntimeError,
                    cached: false,
                    verdict: Verdict::default(),
                    stdout: String::new(),
                    stderr: format!("{e}\n"),
                    exit_code: 1,
                    diagnostics: vec![],
                    assembly: None,
                    rattle_commit: self.rattle_commit.clone(),
                    playable: false,
                    visual: None,
                };
            }
        };

        let started = Instant::now();

        match req.mode {
            ExecutionMode::AnttCheck => {
                let target = if req.files.contains_key("main.antt") {
                    "main.antt"
                } else if req.files.contains_key("proofs/Lib.antt") {
                    "proofs/Lib.antt"
                } else {
                    "specs/Lib.antt"
                };
                let t0 = self.emit_stage(&tx, "typing", started);
                let cmd = vec![
                    "/opt/rattle-ro/bin/antt".to_string(),
                    "check".to_string(),
                    format!("/work/{target}"),
                ];
                match self
                    .run_sandboxed(tool, work.path(), 1024, 64, ANTT_TIMEOUT_SECS, true, &cmd)
                    .await
                {
                    Ok(out) => {
                        let t1 = self.emit_stage(&tx, "theorem", started);
                        let ok = out.exit_code == 0;
                        let diagnostics = if ok {
                            vec![]
                        } else {
                            parse_diagnostics(&out.stderr)
                        };
                        ExecutionResult {
                            job_id: Some(req.job_id),
                            status: if ok {
                                ExecutionStatus::Proved
                            } else {
                                ExecutionStatus::ProofFailed
                            },
                            cached: false,
                            verdict: Verdict {
                                proved: ok,
                                axioms: vec![],
                                unconfined: false,
                                stages_ms: StageDurations {
                                    typing: Some(t0),
                                    theorem: Some(t1.saturating_sub(t0)),
                                    ..Default::default()
                                },
                            },
                            stdout: out.stdout,
                            stderr: out.stderr,
                            exit_code: out.exit_code,
                            diagnostics,
                            assembly: None,
                            rattle_commit: self.rattle_commit.clone(),
                            playable: false,
                            visual: None,
                        }
                    }
                    Err(SandboxErr::Timeout) => timeout_result(req.job_id, &self.rattle_commit),
                    Err(SandboxErr::Internal(e)) => {
                        internal_err_result(req.job_id, &self.rattle_commit, e)
                    }
                }
            }

            ExecutionMode::FastRun => {
                let t_comp = self.emit_stage(&tx, "compiling", started);
                let compile_cmd = vec![
                    "/opt/rattle-ro/bin/rattle".to_string(),
                    "build".to_string(),
                    "--unproved".to_string(),
                    "--out".to_string(),
                    "/work/app".to_string(),
                    "/work/src/main.rt".to_string(),
                ];
                let comp = match self
                    .run_sandboxed(
                        tool,
                        work.path(),
                        1024,
                        64,
                        FAST_COMPILE_TIMEOUT_SECS,
                        true,
                        &compile_cmd,
                    )
                    .await
                {
                    Ok(o) => o,
                    Err(SandboxErr::Timeout) => {
                        return timeout_result(req.job_id, &self.rattle_commit);
                    }
                    Err(SandboxErr::Internal(e)) => {
                        return internal_err_result(req.job_id, &self.rattle_commit, e);
                    }
                };
                if comp.exit_code != 0 {
                    let diagnostics = parse_diagnostics(&comp.stderr);
                    return ExecutionResult {
                        job_id: Some(req.job_id),
                        status: ExecutionStatus::CompileError,
                        cached: false,
                        verdict: Verdict {
                            proved: false,
                            axioms: vec![],
                            unconfined: false,
                            stages_ms: StageDurations {
                                compiling: Some(started.elapsed().as_millis() as u64 - t_comp),
                                ..Default::default()
                            },
                        },
                        stdout: comp.stdout,
                        stderr: comp.stderr,
                        exit_code: comp.exit_code,
                        diagnostics,
                        assembly: None,
                        rattle_commit: self.rattle_commit.clone(),
                        playable: false,
                        visual: None,
                    };
                }

                let bin_path = work.path().join("app");
                let assembly = if req.include_asm {
                    self.extract_asm(&bin_path)
                } else {
                    None
                };

                // Run compiled binary inside a separate, stricter execution-only sandbox.
                let t_run = self.emit_stage(&tx, "running", started);
                let run_cmd = vec!["/work/app".to_string()];
                match self
                    .run_sandboxed(tool, work.path(), 128, 8, RUN_TIMEOUT_SECS, false, &run_cmd)
                    .await
                {
                    Ok(run_out) => {
                        let visual = parse_visual_output(&run_out.stdout);
                        let playable = run_out.stdout.contains("@FRAME")
                            && matches!(
                                &visual,
                                Some(crate::models::VisualOutput::Frames { format, .. }) if format == "platformer"
                            );
                        if playable {
                            let _ = self.bin_store.store_binary(&req.job_id, &bin_path);
                        }
                        ExecutionResult {
                            job_id: Some(req.job_id),
                            status: if run_out.exit_code == 0 {
                                ExecutionStatus::UnprovedOk
                            } else {
                                ExecutionStatus::RuntimeError
                            },
                            cached: false,
                            verdict: Verdict {
                                proved: false,
                                axioms: vec!["unproved_build".to_string()],
                                unconfined: true,
                                stages_ms: StageDurations {
                                    compiling: Some(t_run.saturating_sub(t_comp)),
                                    run: Some(started.elapsed().as_millis() as u64 - t_run),
                                    ..Default::default()
                                },
                            },
                            stdout: run_out.stdout,
                            stderr: run_out.stderr,
                            exit_code: run_out.exit_code,
                            diagnostics: vec![],
                            assembly,
                            rattle_commit: self.rattle_commit.clone(),
                            playable,
                            visual,
                        }
                    }
                    Err(SandboxErr::Timeout) => timeout_result(req.job_id, &self.rattle_commit),
                    Err(SandboxErr::Internal(e)) => {
                        internal_err_result(req.job_id, &self.rattle_commit, e)
                    }
                }
            }

            ExecutionMode::ProveAndRun => {
                let mut stages = StageDurations::default();
                let pipeline_steps = [
                    ("contracts", "contracts"),
                    ("typing", "typing"),
                    ("theorem", "theorem"),
                    ("verdict", "verdict"),
                ];

                let mut last_stderr = String::new();
                for (stage_name, subcmd) in pipeline_steps {
                    let s0 = self.emit_stage(&tx, stage_name, started);
                    let step_cmd = vec![
                        "/opt/rattle-ro/bin/rattle".to_string(),
                        subcmd.to_string(),
                        "--stdlib".to_string(),
                        "/opt/rattle-ro/stdlib".to_string(),
                        "--work".to_string(),
                        "/work".to_string(),
                    ];
                    let out = match self
                        .run_sandboxed(
                            tool,
                            work.path(),
                            6144,
                            64,
                            PROOF_TIMEOUT_SECS,
                            true,
                            &step_cmd,
                        )
                        .await
                    {
                        Ok(o) => o,
                        Err(SandboxErr::Timeout) => {
                            return timeout_result(req.job_id, &self.rattle_commit);
                        }
                        Err(SandboxErr::Internal(e)) => {
                            return internal_err_result(req.job_id, &self.rattle_commit, e);
                        }
                    };

                    let dur = (started.elapsed().as_millis() as u64).saturating_sub(s0);
                    match stage_name {
                        "contracts" => stages.contracts = Some(dur),
                        "typing" => stages.typing = Some(dur),
                        "theorem" => stages.theorem = Some(dur),
                        "verdict" => stages.verdict = Some(dur),
                        _ => {}
                    }

                    if out.exit_code != 0 {
                        let diagnostics = parse_diagnostics(&out.stderr);
                        return ExecutionResult {
                            job_id: Some(req.job_id),
                            status: if stage_name == "contracts" || stage_name == "typing" {
                                ExecutionStatus::CompileError
                            } else {
                                ExecutionStatus::ProofFailed
                            },
                            cached: false,
                            verdict: Verdict {
                                proved: false,
                                axioms: vec![],
                                unconfined: false,
                                stages_ms: stages,
                            },
                            stdout: out.stdout,
                            stderr: out.stderr,
                            exit_code: out.exit_code,
                            diagnostics,
                            assembly: None,
                            rattle_commit: self.rattle_commit.clone(),
                            playable: false,
                            visual: None,
                        };
                    }
                    last_stderr.push_str(&out.stderr);
                }

                // Parse verdict.axioms if emitted by the verifier.
                let axioms_path = work.path().join("verdict.axioms");
                let (axioms, unconfined) = std::fs::read_to_string(&axioms_path)
                    .map(|t| parse_verdict_axioms(&t))
                    .unwrap_or_else(|_| (vec![], false));

                let bin_path = work.path().join("app");
                if !bin_path.is_file() {
                    let comp_cmd = vec![
                        "/opt/rattle-ro/bin/rattle".to_string(),
                        "build".to_string(),
                        "--out".to_string(),
                        "/work/app".to_string(),
                        "/work/src/main.rt".to_string(),
                    ];
                    match self
                        .run_sandboxed(
                            tool,
                            work.path(),
                            2048,
                            64,
                            FAST_COMPILE_TIMEOUT_SECS,
                            true,
                            &comp_cmd,
                        )
                        .await
                    {
                        Ok(o) if o.exit_code == 0 => {}
                        Ok(o) => {
                            let diagnostics = parse_diagnostics(&o.stderr);
                            return ExecutionResult {
                                job_id: Some(req.job_id),
                                status: ExecutionStatus::CompileError,
                                cached: false,
                                verdict: Verdict {
                                    proved: true,
                                    axioms,
                                    unconfined,
                                    stages_ms: stages,
                                },
                                stdout: o.stdout,
                                stderr: o.stderr,
                                exit_code: o.exit_code,
                                diagnostics,
                                assembly: None,
                                rattle_commit: self.rattle_commit.clone(),
                                playable: false,
                                visual: None,
                            };
                        }
                        Err(SandboxErr::Timeout) => {
                            return timeout_result(req.job_id, &self.rattle_commit);
                        }
                        Err(SandboxErr::Internal(e)) => {
                            return internal_err_result(req.job_id, &self.rattle_commit, e);
                        }
                    }
                }

                let assembly = if req.include_asm {
                    self.extract_asm(&bin_path)
                } else {
                    None
                };

                let r0 = self.emit_stage(&tx, "running", started);
                let run_cmd = vec!["/work/app".to_string()];
                match self
                    .run_sandboxed(tool, work.path(), 128, 8, RUN_TIMEOUT_SECS, false, &run_cmd)
                    .await
                {
                    Ok(run_out) => {
                        stages.run = Some((started.elapsed().as_millis() as u64).saturating_sub(r0));
                        let visual = parse_visual_output(&run_out.stdout);
                        let playable = matches!(
                            &visual,
                            Some(crate::models::VisualOutput::Frames { format, .. }) if format == "platformer"
                        );
                        if playable {
                            let _ = self.bin_store.store_binary(&req.job_id, &bin_path);
                        }
                        ExecutionResult {
                            job_id: Some(req.job_id),
                            status: if run_out.exit_code == 0 {
                                ExecutionStatus::Proved
                            } else {
                                ExecutionStatus::RuntimeError
                            },
                            cached: false,
                            verdict: Verdict {
                                proved: true,
                                axioms,
                                unconfined,
                                stages_ms: stages,
                            },
                            stdout: run_out.stdout,
                            stderr: if run_out.stderr.is_empty() {
                                last_stderr
                            } else {
                                run_out.stderr
                            },
                            exit_code: run_out.exit_code,
                            diagnostics: vec![],
                            assembly,
                            rattle_commit: self.rattle_commit.clone(),
                            playable,
                            visual,
                        }
                    }
                    Err(SandboxErr::Timeout) => timeout_result(req.job_id, &self.rattle_commit),
                    Err(SandboxErr::Internal(e)) => {
                        internal_err_result(req.job_id, &self.rattle_commit, e)
                    }
                }
            }
        }
    }

    fn resolve_binary(&self, job_id: &str) -> Option<PathBuf> {
        self.bin_store.resolve(job_id)
    }
}

fn timeout_result(job_id: String, commit: &str) -> ExecutionResult {
    ExecutionResult {
        job_id: Some(job_id),
        status: ExecutionStatus::Timeout,
        cached: false,
        verdict: Verdict::default(),
        stdout: String::new(),
        stderr: "Execution exceeded time limit and was terminated by sandbox.\n".to_string(),
        exit_code: 124,
        diagnostics: vec![],
        assembly: None,
        rattle_commit: commit.to_string(),
        playable: false,
        visual: None,
    }
}

fn internal_err_result(job_id: String, commit: &str, err: String) -> ExecutionResult {
    ExecutionResult {
        job_id: Some(job_id),
        status: ExecutionStatus::RuntimeError,
        cached: false,
        verdict: Verdict::default(),
        stdout: String::new(),
        stderr: format!("sandbox error: {err}\n"),
        exit_code: 1,
        diagnostics: vec![],
        assembly: None,
        rattle_commit: commit.to_string(),
        playable: false,
        visual: None,
    }
}

/// Parses `verdict.axioms` lines into `(axioms, unconfined)`.
pub fn parse_verdict_axioms(text: &str) -> (Vec<String>, bool) {
    let mut axioms = Vec::new();
    let mut unconfined = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        let cleaned = line
            .strip_prefix("axiom ")
            .or_else(|| line.strip_prefix("- "))
            .unwrap_or(line)
            .trim();
        if cleaned.is_empty() {
            continue;
        }
        if cleaned.contains("unconfined") || cleaned.starts_with("io.") {
            unconfined = true;
        }
        if !axioms.contains(&cleaned.to_string()) {
            axioms.push(cleaned.to_string());
        }
    }
    (axioms, unconfined)
}

/// Filters `objdump -d --demangle` output to keep user symbols and drop libc/runtime noise.
pub fn extract_user_asm(objdump_output: &str) -> String {
    const SKIP_PREFIXES: &[&str] = &[
        "_start",
        "__libc",
        "__do_global",
        "deregister_tm_clones",
        "register_tm_clones",
        "frame_dummy",
        "_init",
        "_fini",
        "rattle_rt_",
    ];

    let mut out = Vec::new();
    let mut keep = false;

    for line in objdump_output.lines() {
        let trimmed = line.trim();
        if trimmed.ends_with(">:") && trimmed.contains('<') {
            if let (Some(start), Some(end)) = (trimmed.find('<'), trimmed.rfind(">:")) {
                let sym = &trimmed[start + 1..end];
                keep = !SKIP_PREFIXES.iter().any(|p| sym.starts_with(p));
                if keep {
                    if !out.is_empty() {
                        out.push(String::new());
                    }
                    out.push(line.to_string());
                }
                continue;
            }
        }
        if keep && !trimmed.is_empty() {
            out.push(line.to_string());
        }
    }

    out.join("\n")
}

/// Parses common Rattle, Rust, and AnTT diagnostic formats from stderr.
pub fn parse_diagnostics(stderr: &str) -> Vec<Diagnostic> {
    let mut diags = Vec::new();
    let lines: Vec<&str> = stderr.lines().collect();

    for (idx, line) in lines.iter().enumerate() {
        let t = line.trim();

        // Format 1: `src/main.rt:4:12: error: message`
        if let Some((loc, rest)) = t.split_once(": error:") {
            let parts: Vec<&str> = loc.rsplitn(3, ':').collect();
            if parts.len() == 3 {
                if let (Ok(col), Ok(ln)) = (parts[0].parse::<usize>(), parts[1].parse::<usize>()) {
                    diags.push(Diagnostic {
                        file: parts[2].trim().to_string(),
                        line: ln,
                        col,
                        severity: "error".to_string(),
                        message: rest.trim().to_string(),
                    });
                    continue;
                }
            }
        }

        // Format 2: `--> src/main.rt:4:12` preceded by `error...: message`
        if let Some(loc) = t.strip_prefix("-->").map(str::trim) {
            let parts: Vec<&str> = loc.rsplitn(3, ':').collect();
            if parts.len() == 3 {
                if let (Ok(col), Ok(ln)) = (parts[0].parse::<usize>(), parts[1].parse::<usize>()) {
                    let msg = if idx > 0 {
                        lines[idx - 1].trim().to_string()
                    } else {
                        "verification or compile error".to_string()
                    };
                    diags.push(Diagnostic {
                        file: parts[2].trim().to_string(),
                        line: ln,
                        col,
                        severity: "error".to_string(),
                        message: msg,
                    });
                }
            }
        }
    }

    diags
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_verdict_axioms_and_unconfined() {
        let (axioms, unconfined) =
            parse_verdict_axioms("# trusted axioms\n- io.stdout\naxiom classical.em\n");
        assert!(unconfined);
        assert_eq!(axioms, vec!["io.stdout", "classical.em"]);
    }

    #[test]
    fn filters_runtime_symbols_from_objdump() {
        let dump = "\
app:     file format elf64-x86-64\n\
0000000000001000 <_start>:\n\
  1000: xor ebp, ebp\n\
0000000000001040 <safe_div>:\n\
  1040: mov eax, edi\n\
  1042: idiv esi\n\
  1044: ret\n";
        let user = extract_user_asm(dump);
        assert!(!user.contains("_start"));
        assert!(user.contains("<safe_div>"));
        assert!(user.contains("idiv esi"));
    }

    #[test]
    fn parses_colon_and_arrow_diagnostics() {
        let err = "src/main.rt:4:12: error: bounds check failed\nerror: bad proof\n  --> proofs/Lib.antt:9:3\n";
        let diags = parse_diagnostics(err);
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].file, "src/main.rt");
        assert_eq!(diags[0].line, 4);
        assert_eq!(diags[1].file, "proofs/Lib.antt");
        assert_eq!(diags[1].line, 9);
    }
}
