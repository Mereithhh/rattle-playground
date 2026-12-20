use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde::Deserialize;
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

#[derive(Debug, Clone, Deserialize)]
struct LogicRoot {
    name: String,
    path: String,
    #[serde(default)]
    linux_only: bool,
}

#[derive(Debug, Clone, Deserialize)]
struct RattleManifest {
    libs_ordered: Vec<String>,
    interfaces: Vec<String>,
    build_deps: Vec<String>,
    library_crates: String,
    logic_hashes: String,
    linux_logic_hashes: String,
    checked_logic: String,
    checked_linux_logic: String,
    logic_roots: Vec<LogicRoot>,
}

#[derive(Clone)]
pub struct RealSandboxEngine {
    rattle_ro_dir: PathBuf,
    rattle_commit: String,
    bin_store: BinStore,
    tool: Option<SandboxTool>,
    manifest: Option<RattleManifest>,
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
        let manifest_path = rattle_ro_dir.join("manifest.json");
        let manifest = std::fs::read_to_string(&manifest_path)
            .ok()
            .and_then(|s| serde_json::from_str::<RattleManifest>(&s).ok());
        if manifest.is_some() {
            tracing::info!(path = ?manifest_path, "loaded rattle-ro manifest.json");
        } else {
            tracing::warn!(path = ?manifest_path, "rattle-ro manifest.json not found or invalid");
        }
        Self {
            rattle_ro_dir,
            rattle_commit,
            bin_store,
            tool,
            manifest,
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

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o755));
        }

        for (rel, content) in &req.files {
            let full = tmp.path().join(rel);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create dir {:?}: {e}", parent))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ =
                        std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o755));
                }
            }
            std::fs::write(&full, content.as_bytes())
                .map_err(|e| format!("failed to write {:?}: {e}", full))?;
        }

        // Write minimal antt-project.json for standalone AnTT checks.
        let antt_project = r#"{
  "name": "scratch",
  "src": ".",
  "mounts": {
    "std": "/opt/rattle-ro/antt-lib",
    "native": "/opt/rattle-ro/antt-lib/native",
    "text": "/opt/rattle-ro/antt-lib/native-text",
    "reals": "/opt/rattle-ro/antt-lib/reals",
    "solver": "/opt/rattle-ro/antt-lib/solver"
  }
}
"#;
        std::fs::write(tmp.path().join("antt-project.json"), antt_project)
            .map_err(|e| format!("failed to write antt-project.json: {e}"))?;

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
                    "--disable_clone_newcgroup",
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
                    "256",
                    "--rlimit_nofile",
                    "256",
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
                if !mount_ro_toolchain {
                    c.arg("--disable_proc");
                }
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
                        "ANTT_CACHE_DIR=/tmp/antt-cache",
                        "--env",
                        "GLIBC_TUNABLES=glibc.malloc.top_pad=67108864:glibc.malloc.tcache_count=1000",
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
                "--disable_clone_newcgroup",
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
                "256",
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
                if req.files.contains_key("main.antt") {
                    // Standalone AnTT proof: check main.antt as Lib.antt under antt-project.json
                    let _ = std::fs::copy(work.path().join("main.antt"), work.path().join("Lib.antt"));
                    let t0 = self.emit_stage(&tx, "typing", started);
                    let cmd = vec![
                        "/opt/rattle-ro/bin/antt".to_string(),
                        "check".to_string(),
                        "--no-cache".to_string(),
                        "--process-memory".to_string(),
                        "1GiB".to_string(),
                        "/work/Lib.antt".to_string(),
                    ];
                    match self
                        .run_sandboxed(tool, work.path(), 8192, 64, ANTT_TIMEOUT_SECS, true, &cmd)
                        .await
                    {
                        Ok(out) => {
                            let t1 = self.emit_stage(&tx, "theorem", started);
                            let ok = out.exit_code == 0;
                            let norm_stdout = normalize_antt_paths(&out.stdout, &req.files);
                            let norm_stderr = normalize_antt_paths(&out.stderr, &req.files);
                            let diagnostics = if ok {
                                vec![]
                            } else {
                                let combined = format!("{}\n{}", out.stdout, out.stderr);
                                parse_diagnostics_for_files(&combined, &req.files)
                            };
                            let (stdout, stderr) = if ok {
                                let merged = if norm_stdout.trim().is_empty() {
                                    norm_stderr
                                } else if norm_stderr.trim().is_empty() {
                                    norm_stdout
                                } else {
                                    format!(
                                        "{}\n{}",
                                        norm_stdout.trim_end(),
                                        norm_stderr.trim_start()
                                    )
                                };
                                (merged, String::new())
                            } else {
                                (norm_stdout, norm_stderr)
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
                                stdout,
                                stderr,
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
                } else if req.files.contains_key("src/main.rt") {
                    // Proof-only AnTT check for a Rattle crate (no verdict link / no binary run).
                    let Some(manifest) = self.manifest.as_ref() else {
                        return internal_err_result(
                            req.job_id,
                            &self.rattle_commit,
                            "missing /opt/rattle-ro/manifest.json".to_string(),
                        );
                    };
                    let mut stages = StageDurations::default();

                    let s_body = self.emit_stage(&tx, "typing", started);
                    let bodies_cmd = vec![
                        "/opt/rattle-ro/bin/rattle".to_string(),
                        "bodies".to_string(),
                        "--crate-name".to_string(),
                        "playground".to_string(),
                        "--output".to_string(),
                        "/work/playground.rtb".to_string(),
                        "--interface".to_string(),
                        "/opt/rattle-ro/lib/core/core.rti".to_string(),
                        "--interface".to_string(),
                        "/opt/rattle-ro/lib/std/std.rti".to_string(),
                        "--codegen-interface".to_string(),
                        "/opt/rattle-ro/lib/core/core.rtc".to_string(),
                        "--codegen-interface".to_string(),
                        "/opt/rattle-ro/lib/std/std.rtc".to_string(),
                        "/work/src/main.rt".to_string(),
                    ];
                    let bodies_out = match self
                        .run_sandboxed(
                            tool,
                            work.path(),
                            2048,
                            64,
                            FAST_COMPILE_TIMEOUT_SECS,
                            true,
                            &bodies_cmd,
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
                    stages.typing = Some((started.elapsed().as_millis() as u64).saturating_sub(s_body));
                    if bodies_out.exit_code != 0 {
                        let diagnostics = parse_diagnostics_for_files(&bodies_out.stderr, &req.files);
                        return ExecutionResult {
                            job_id: Some(req.job_id),
                            status: ExecutionStatus::CompileError,
                            cached: false,
                            verdict: Verdict {
                                proved: false,
                                axioms: vec![],
                                unconfined: false,
                                stages_ms: stages,
                            },
                            stdout: bodies_out.stdout,
                            stderr: normalize_antt_paths(&bodies_out.stderr, &req.files),
                            exit_code: bodies_out.exit_code,
                            diagnostics,
                            assembly: None,
                            rattle_commit: self.rattle_commit.clone(),
                            playable: false,
                            visual: None,
                        };
                    }

                    let s_thm = self.emit_stage(&tx, "theorem", started);
                    let mut thm_cmd = vec![
                        "/opt/rattle-ro/bin/rattle".to_string(),
                        "theorem".to_string(),
                        "--crate-name".to_string(),
                        "playground".to_string(),
                        "--output".to_string(),
                        "/work/playground.theorem".to_string(),
                        "--threads".to_string(),
                        "4".to_string(),
                        "--logic-hashes".to_string(),
                        manifest.logic_hashes.clone(),
                    ];
                    for r in &manifest.logic_roots {
                        if !r.linux_only {
                            thm_cmd.push("--logic".to_string());
                            thm_cmd.push(format!("{}={}", r.name, r.path));
                        }
                    }
                    thm_cmd.push("--checked-logic".to_string());
                    thm_cmd.push(manifest.checked_logic.clone());
                    for iface in &manifest.interfaces {
                        thm_cmd.push("--interface".to_string());
                        thm_cmd.push(iface.clone());
                    }
                    for lib in &manifest.libs_ordered {
                        thm_cmd.push("--contracts".to_string());
                        thm_cmd.push(format!("/opt/rattle-ro/lib/{lib}/{lib}.contracts"));
                    }
                    let mut extras = Vec::new();
                    if req.files.contains_key("specs/Lib.antt") {
                        thm_cmd.push("--spec".to_string());
                        thm_cmd.push("Lib.antt=/work/specs/Lib.antt".to_string());
                        extras.push("specs/Lib.antt");
                    }
                    if req.files.contains_key("proofs/Lib.antt") {
                        thm_cmd.push("--antt".to_string());
                        thm_cmd.push("Lib.antt=/work/proofs/Lib.antt".to_string());
                        extras.push("proofs/Lib.antt");
                    }
                    thm_cmd.push("--untracked".to_string());
                    thm_cmd.push("/work/src/main.rt".to_string());

                    let thm_out = match self
                        .run_sandboxed(
                            tool,
                            work.path(),
                            8192,
                            64,
                            PROOF_TIMEOUT_SECS,
                            true,
                            &thm_cmd,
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
                    stages.theorem =
                        Some((started.elapsed().as_millis() as u64).saturating_sub(s_thm));
                    if thm_out.exit_code != 0 {
                        let diagnostics = parse_diagnostics_for_files(&thm_out.stderr, &req.files);
                        return ExecutionResult {
                            job_id: Some(req.job_id),
                            status: ExecutionStatus::ProofFailed,
                            cached: false,
                            verdict: Verdict {
                                proved: false,
                                axioms: vec![],
                                unconfined: false,
                                stages_ms: stages,
                            },
                            stdout: normalize_antt_paths(&thm_out.stdout, &req.files),
                            stderr: normalize_antt_paths(&thm_out.stderr, &req.files),
                            exit_code: thm_out.exit_code,
                            diagnostics,
                            assembly: None,
                            rattle_commit: self.rattle_commit.clone(),
                            playable: false,
                            visual: None,
                        };
                    }

                    let checked_label = if extras.is_empty() {
                        "src/main.rt".to_string()
                    } else {
                        format!("src/main.rt (+ {})", extras.join(", "))
                    };
                    let summary = format!(
                        "AnTT theorem check passed: {checked_label} — all contracts and proof obligations admitted (0 errors, no binary executed).\n"
                    );
                    ExecutionResult {
                        job_id: Some(req.job_id),
                        status: ExecutionStatus::Proved,
                        cached: false,
                        verdict: Verdict {
                            proved: true,
                            axioms: vec![],
                            unconfined: false,
                            stages_ms: stages,
                        },
                        stdout: summary,
                        stderr: String::new(),
                        exit_code: 0,
                        diagnostics: vec![],
                        assembly: None,
                        rattle_commit: self.rattle_commit.clone(),
                        playable: false,
                        visual: None,
                    }
                } else {
                    ExecutionResult {
                        job_id: Some(req.job_id),
                        status: ExecutionStatus::CompileError,
                        cached: false,
                        verdict: Verdict::default(),
                        stdout: String::new(),
                        stderr: "AnTT Check requires main.antt or src/main.rt.\n".to_string(),
                        exit_code: 1,
                        diagnostics: vec![],
                        assembly: None,
                        rattle_commit: self.rattle_commit.clone(),
                        playable: false,
                        visual: None,
                    }
                }
            }

            ExecutionMode::FastRun => {
                let Some(manifest) = self.manifest.as_ref() else {
                    return internal_err_result(
                        req.job_id,
                        &self.rattle_commit,
                        "missing /opt/rattle-ro/manifest.json".to_string(),
                    );
                };
                let t_comp = self.emit_stage(&tx, "compiling", started);
                let mut compile_cmd = vec![
                    "/opt/rattle-ro/bin/rattle".to_string(),
                    "build".to_string(),
                    "--unproved".to_string(),
                    "--crate-name".to_string(),
                    "playground".to_string(),
                    "--output".to_string(),
                    "/work/app".to_string(),
                    "--table-space".to_string(),
                    "33554432".to_string(),
                    "--library-crates".to_string(),
                    manifest.library_crates.clone(),
                ];
                for dep in &manifest.build_deps {
                    compile_cmd.push(dep.clone());
                }
                compile_cmd.push(format!(
                    "playground=/work/src/main.rt,{}",
                    manifest.library_crates
                ));
                let comp = match self
                    .run_sandboxed(
                        tool,
                        work.path(),
                        2048,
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
                    let diagnostics = parse_diagnostics_for_files(&comp.stderr, &req.files);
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
                    .run_sandboxed(tool, work.path(), 256, 8, RUN_TIMEOUT_SECS, false, &run_cmd)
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
                            let _ = self.bin_store.store_persistent(&req.cache_key, &bin_path);
                        }
                        let main_returns_u8 = req
                            .files
                            .get("src/main.rt")
                            .map(|s| s.contains("fn main() -> u8"))
                            .unwrap_or(false);
                        let clean_exit = run_out.exit_code == 0
                            || (main_returns_u8
                                && (0..=125).contains(&run_out.exit_code)
                                && !run_out.stderr.contains("panicked"));
                        ExecutionResult {
                            job_id: Some(req.job_id),
                            status: if clean_exit {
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
                let Some(manifest) = self.manifest.as_ref() else {
                    return internal_err_result(
                        req.job_id,
                        &self.rattle_commit,
                        "missing /opt/rattle-ro/manifest.json".to_string(),
                    );
                };
                let mut stages = StageDurations::default();
                let mut last_stderr = String::new();

                // Step 1: bodies (fast MIR extraction for verdict optimizer)
                let s_body = self.emit_stage(&tx, "contracts", started);
                let bodies_cmd = vec![
                    "/opt/rattle-ro/bin/rattle".to_string(),
                    "bodies".to_string(),
                    "--crate-name".to_string(),
                    "playground".to_string(),
                    "--output".to_string(),
                    "/work/playground.rtb".to_string(),
                    "--interface".to_string(),
                    "/opt/rattle-ro/lib/core/core.rti".to_string(),
                    "--interface".to_string(),
                    "/opt/rattle-ro/lib/std/std.rti".to_string(),
                    "--codegen-interface".to_string(),
                    "/opt/rattle-ro/lib/core/core.rtc".to_string(),
                    "--codegen-interface".to_string(),
                    "/opt/rattle-ro/lib/std/std.rtc".to_string(),
                    "/work/src/main.rt".to_string(),
                ];
                let bodies_out = match self
                    .run_sandboxed(
                        tool,
                        work.path(),
                        2048,
                        64,
                        FAST_COMPILE_TIMEOUT_SECS,
                        true,
                        &bodies_cmd,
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
                stages.contracts = Some((started.elapsed().as_millis() as u64).saturating_sub(s_body));
                if bodies_out.exit_code != 0 {
                    let diagnostics = parse_diagnostics_for_files(&bodies_out.stderr, &req.files);
                    return ExecutionResult {
                        job_id: Some(req.job_id),
                        status: ExecutionStatus::CompileError,
                        cached: false,
                        verdict: Verdict {
                            proved: false,
                            axioms: vec![],
                            unconfined: false,
                            stages_ms: stages,
                        },
                        stdout: bodies_out.stdout,
                        stderr: bodies_out.stderr,
                        exit_code: bodies_out.exit_code,
                        diagnostics,
                        assembly: None,
                        rattle_commit: self.rattle_commit.clone(),
                        playable: false,
                        visual: None,
                    };
                }
                last_stderr.push_str(&bodies_out.stderr);

                // Step 2: theorem (real AnTT proof check of specs/ + proofs/ + src/main.rt)
                let s_thm = self.emit_stage(&tx, "theorem", started);
                let mut thm_cmd = vec![
                    "/opt/rattle-ro/bin/rattle".to_string(),
                    "theorem".to_string(),
                    "--crate-name".to_string(),
                    "playground".to_string(),
                    "--output".to_string(),
                    "/work/playground.theorem".to_string(),
                    "--threads".to_string(),
                    "4".to_string(),
                    "--logic-hashes".to_string(),
                    manifest.logic_hashes.clone(),
                ];
                for r in &manifest.logic_roots {
                    if !r.linux_only {
                        thm_cmd.push("--logic".to_string());
                        thm_cmd.push(format!("{}={}", r.name, r.path));
                    }
                }
                thm_cmd.push("--checked-logic".to_string());
                thm_cmd.push(manifest.checked_logic.clone());
                for iface in &manifest.interfaces {
                    thm_cmd.push("--interface".to_string());
                    thm_cmd.push(iface.clone());
                }
                for lib in &manifest.libs_ordered {
                    thm_cmd.push("--contracts".to_string());
                    thm_cmd.push(format!("/opt/rattle-ro/lib/{lib}/{lib}.contracts"));
                }
                if req.files.contains_key("specs/Lib.antt") {
                    thm_cmd.push("--spec".to_string());
                    thm_cmd.push("Lib.antt=/work/specs/Lib.antt".to_string());
                }
                if req.files.contains_key("proofs/Lib.antt") {
                    thm_cmd.push("--antt".to_string());
                    thm_cmd.push("Lib.antt=/work/proofs/Lib.antt".to_string());
                }
                thm_cmd.push("--untracked".to_string());
                thm_cmd.push("/work/src/main.rt".to_string());

                let thm_out = match self
                    .run_sandboxed(
                        tool,
                        work.path(),
                        8192,
                        64,
                        PROOF_TIMEOUT_SECS,
                        true,
                        &thm_cmd,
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
                stages.theorem = Some((started.elapsed().as_millis() as u64).saturating_sub(s_thm));
                if thm_out.exit_code != 0 {
                    let diagnostics = parse_diagnostics_for_files(&thm_out.stderr, &req.files);
                    return ExecutionResult {
                        job_id: Some(req.job_id),
                        status: ExecutionStatus::ProofFailed,
                        cached: false,
                        verdict: Verdict {
                            proved: false,
                            axioms: vec![],
                            unconfined: false,
                            stages_ms: stages,
                        },
                        stdout: thm_out.stdout,
                        stderr: thm_out.stderr,
                        exit_code: thm_out.exit_code,
                        diagnostics,
                        assembly: None,
                        rattle_commit: self.rattle_commit.clone(),
                        playable: false,
                        visual: None,
                    };
                }
                last_stderr.push_str(&thm_out.stderr);

                // Step 3: verdict (link stdlib theorems + emit verified x86-64 ELF)
                let s_vrd = self.emit_stage(&tx, "verdict", started);
                let mut vrd_cmd = vec![
                    "/opt/rattle-ro/bin/rattle".to_string(),
                    "verdict".to_string(),
                    "--crate-name".to_string(),
                    "playground".to_string(),
                    "--output".to_string(),
                    "/work/app".to_string(),
                    "--threads".to_string(),
                    "4".to_string(),
                    "--table-space".to_string(),
                    "33554432".to_string(),
                    "--logic-hashes".to_string(),
                    manifest.linux_logic_hashes.clone(),
                ];
                for r in &manifest.logic_roots {
                    vrd_cmd.push("--logic".to_string());
                    vrd_cmd.push(format!("{}={}", r.name, r.path));
                }
                vrd_cmd.push("--checked-logic".to_string());
                vrd_cmd.push(manifest.checked_linux_logic.clone());
                vrd_cmd.push("--no-fallback".to_string());
                for lib in &manifest.libs_ordered {
                    vrd_cmd.push("--bodies".to_string());
                    vrd_cmd.push(format!("/opt/rattle-ro/lib/{lib}/{lib}.rtb"));
                }
                vrd_cmd.push("--bodies".to_string());
                vrd_cmd.push("/work/playground.rtb".to_string());
                for lib in &manifest.libs_ordered {
                    vrd_cmd.push(format!("/opt/rattle-ro/lib/{lib}/{lib}.theorem"));
                }
                vrd_cmd.push("/work/playground.theorem".to_string());

                let vrd_out = match self
                    .run_sandboxed(
                        tool,
                        work.path(),
                        8192,
                        64,
                        PROOF_TIMEOUT_SECS,
                        true,
                        &vrd_cmd,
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
                stages.verdict = Some((started.elapsed().as_millis() as u64).saturating_sub(s_vrd));
                if vrd_out.exit_code != 0 {
                    let diagnostics = parse_diagnostics_for_files(&vrd_out.stderr, &req.files);
                    return ExecutionResult {
                        job_id: Some(req.job_id),
                        status: ExecutionStatus::ProofFailed,
                        cached: false,
                        verdict: Verdict {
                            proved: false,
                            axioms: vec![],
                            unconfined: false,
                            stages_ms: stages,
                        },
                        stdout: vrd_out.stdout,
                        stderr: vrd_out.stderr,
                        exit_code: vrd_out.exit_code,
                        diagnostics,
                        assembly: None,
                        rattle_commit: self.rattle_commit.clone(),
                        playable: false,
                        visual: None,
                    };
                }
                last_stderr.push_str(&vrd_out.stderr);

                // Parse axioms printed by verdict or verdict.axioms file if emitted.
                let axioms_path = work.path().join("app.axioms");
                let (axioms, unconfined) = if let Ok(t) = std::fs::read_to_string(&axioms_path) {
                    parse_verdict_axioms(&t)
                } else {
                    parse_verdict_axioms(&vrd_out.stderr)
                };

                let bin_path = work.path().join("app");
                let assembly = if req.include_asm {
                    self.extract_asm(&bin_path)
                } else {
                    None
                };

                let r0 = self.emit_stage(&tx, "running", started);
                let run_cmd = vec!["/work/app".to_string()];
                match self
                    .run_sandboxed(tool, work.path(), 256, 8, RUN_TIMEOUT_SECS, false, &run_cmd)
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
                            let _ = self.bin_store.store_persistent(&req.cache_key, &bin_path);
                        }
                        let main_returns_u8 = req
                            .files
                            .get("src/main.rt")
                            .map(|s| s.contains("fn main() -> u8"))
                            .unwrap_or(false);
                        let clean_exit = run_out.exit_code == 0
                            || (main_returns_u8
                                && (0..=125).contains(&run_out.exit_code)
                                && !run_out.stderr.contains("panicked"));
                        ExecutionResult {
                            job_id: Some(req.job_id),
                            status: if clean_exit {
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
                            stderr: if clean_exit {
                                run_out.stderr
                            } else if run_out.stderr.is_empty() {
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

    fn restore_playable(&self, cache_key: &str, job_id: &str) -> bool {
        self.bin_store.restore_to_job(cache_key, job_id).is_some()
    }

    async fn ensure_playable_binary(
        &self,
        cache_key: &str,
        job_id: &str,
        req: &crate::models::ExecuteRequest,
    ) -> Result<String, String> {
        if self.bin_store.restore_to_job(cache_key, job_id).is_some() {
            return Ok(job_id.to_string());
        }
        let Some(tool) = self.tool else {
            return Err("sandbox runtime unavailable".to_string());
        };
        let Some(manifest) = self.manifest.as_ref() else {
            return Err("missing /opt/rattle-ro/manifest.json".to_string());
        };
        let job_req = JobRequest {
            job_id: job_id.to_string(),
            cache_key: cache_key.to_string(),
            mode: ExecutionMode::FastRun,
            dialect: req.dialect,
            files: req.files.clone(),
            include_asm: false,
        };
        let work = self.stage_workspace(&job_req)?;
        let mut compile_cmd = vec![
            "/opt/rattle-ro/bin/rattle".to_string(),
            "build".to_string(),
            "--unproved".to_string(),
            "--crate-name".to_string(),
            "playground".to_string(),
            "--output".to_string(),
            "/work/app".to_string(),
            "--table-space".to_string(),
            "33554432".to_string(),
            "--library-crates".to_string(),
            manifest.library_crates.clone(),
        ];
        for dep in &manifest.build_deps {
            compile_cmd.push(dep.clone());
        }
        compile_cmd.push(format!(
            "playground=/work/src/main.rt,{}",
            manifest.library_crates
        ));
        match self
            .run_sandboxed(
                tool,
                work.path(),
                2048,
                64,
                FAST_COMPILE_TIMEOUT_SECS,
                true,
                &compile_cmd,
            )
            .await
        {
            Ok(o) if o.exit_code == 0 => {
                let bin_path = work.path().join("app");
                self.bin_store.store_persistent(cache_key, &bin_path)?;
                self.bin_store.store_binary(job_id, &bin_path)?;
                Ok(job_id.to_string())
            }
            Ok(o) => Err(format!(
                "failed to compile interactive binary: {}",
                o.stderr.trim()
            )),
            Err(SandboxErr::Timeout) => Err("interactive compile timed out".to_string()),
            Err(SandboxErr::Internal(e)) => Err(e),
        }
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
        if line.is_empty()
            || line.starts_with('#')
            || line.starts_with("//")
            || line.starts_with("note:")
            || line.starts_with("warning:")
        {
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
    const MAX_ASM_BYTES: usize = 96 * 1024;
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
        "core::",
        "alloc::",
        "heap::",
        "global::",
        "access::",
        "os::",
        "std::",
        "core-",
        "alloc-",
        "heap-",
        "global-",
        "access-",
        "os-",
        "std-",
    ];

    let mut out = Vec::new();
    let mut keep = false;
    let mut bytes = 0usize;
    let mut truncated = false;

    for line in objdump_output.lines() {
        let trimmed = line.trim();
        if trimmed.ends_with(">:") && trimmed.contains('<') {
            if let (Some(start), Some(end)) = (trimmed.find('<'), trimmed.rfind(">:")) {
                let sym = &trimmed[start + 1..end];
                keep = !SKIP_PREFIXES.iter().any(|p| sym.starts_with(p));
                if keep {
                    if bytes + line.len() + 2 > MAX_ASM_BYTES {
                        truncated = true;
                        break;
                    }
                    if !out.is_empty() {
                        out.push(String::new());
                        bytes += 1;
                    }
                    out.push(line.to_string());
                    bytes += line.len() + 1;
                }
                continue;
            }
        }
        if keep && !trimmed.is_empty() {
            if bytes + line.len() + 1 > MAX_ASM_BYTES {
                truncated = true;
                break;
            }
            out.push(line.to_string());
            bytes += line.len() + 1;
        }
    }

    if truncated {
        out.push(String::new());
        out.push("; ... [assembly truncated at 96 KiB for readability]".to_string());
    }

    out.join("\n")
}

fn normalize_diag_file(
    raw: &str,
    files: &std::collections::HashMap<String, String>,
) -> String {
    let mut s = raw.trim();
    if let Some(stripped) = s.strip_prefix("/work/") {
        s = stripped;
    } else if let Some(stripped) = s.strip_prefix("./") {
        s = stripped;
    }
    if s == "Lib.antt" && files.contains_key("main.antt") && !files.contains_key("Lib.antt") {
        return "main.antt".to_string();
    }
    s.to_string()
}

fn normalize_antt_paths(
    text: &str,
    files: &std::collections::HashMap<String, String>,
) -> String {
    if files.contains_key("main.antt") && !files.contains_key("Lib.antt") {
        text.replace("/work/Lib.antt", "main.antt")
            .replace("/work/", "")
    } else {
        text.replace("/work/", "")
    }
}

/// Parses common Rattle, Rust, and AnTT diagnostic formats from stderr.
pub fn parse_diagnostics(stderr: &str) -> Vec<Diagnostic> {
    let empty = std::collections::HashMap::new();
    parse_diagnostics_for_files(stderr, &empty)
}

/// Parses Rattle, Rust, and AnTT diagnostic formats, normalizing sandbox paths back to user files.
pub fn parse_diagnostics_for_files(
    stderr: &str,
    files: &std::collections::HashMap<String, String>,
) -> Vec<Diagnostic> {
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
                        file: normalize_diag_file(parts[2], files),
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
                        file: normalize_diag_file(parts[2], files),
                        line: ln,
                        col,
                        severity: "error".to_string(),
                        message: msg,
                    });
                    continue;
                }
            }
        }

        // Format 3: AnTT `<path>:<line>:<col>: <Kind>: <msg>` where <Kind> starts with uppercase ASCII
        let parts: Vec<&str> = t.splitn(4, ':').collect();
        if parts.len() == 4 {
            let path = parts[0].trim();
            if let (Ok(ln), Ok(col)) = (parts[1].trim().parse::<usize>(), parts[2].trim().parse::<usize>()) {
                let tail = parts[3].trim();
                if let Some((kind, msg)) = tail.split_once(':') {
                    let kind_t = kind.trim();
                    let is_valid_kind = !kind_t.is_empty()
                        && kind_t != "note"
                        && kind_t != "warning"
                        && kind_t.as_bytes()[0].is_ascii_uppercase()
                        && kind_t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
                    if is_valid_kind && !path.is_empty() {
                        diags.push(Diagnostic {
                            file: normalize_diag_file(path, files),
                            line: ln,
                            col,
                            severity: "error".to_string(),
                            message: format!("{kind_t}: {}", msg.trim()),
                        });
                    }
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

    #[test]
    fn parses_antt_diagnostics_and_maps_lib_to_main() {
        let mut files = std::collections::HashMap::new();
        files.insert("main.antt".to_string(), "total : 1 ≡ 2".to_string());
        let err = "/work/Lib.antt:12:1: TypeMismatch: expected 25, found 26\n\
                   /work/Lib.antt:4:39: Scope: module `std.Nat` has no `add_zero`\n\
                   /work/Lib.antt:12:1: note: harmless hint\n";
        let diags = parse_diagnostics_for_files(err, &files);
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].file, "main.antt");
        assert_eq!(diags[0].line, 12);
        assert_eq!(diags[0].col, 1);
        assert!(diags[0].message.starts_with("TypeMismatch:"));
        assert_eq!(diags[1].file, "main.antt");
        assert_eq!(diags[1].line, 4);
        assert!(diags[1].message.starts_with("Scope:"));
    }
}
