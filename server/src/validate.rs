use std::collections::HashMap;

use sha2::{Digest, Sha256};

use crate::models::{ApiErrorBody, Dialect, ExecutionMode};

pub const MAX_TOTAL_BYTES: usize = 32 * 1024; // 32 KiB
pub const ALLOWED_PATHS: &[&str] = &["src/main.rt", "specs/Lib.antt", "proofs/Lib.antt", "main.antt"];

#[derive(Debug, Clone)]
pub struct ValidationError {
    pub error: String,
    pub recovery: String,
}

impl ValidationError {
    pub fn into_body(self) -> ApiErrorBody {
        ApiErrorBody {
            error: self.error,
            recovery: self.recovery,
        }
    }
}

pub fn validate_files(files: &HashMap<String, String>) -> Result<(), ValidationError> {
    if files.is_empty() {
        return Err(ValidationError {
            error: "No source files provided.".to_string(),
            recovery: "Include at least one file such as src/main.rt or main.antt.".to_string(),
        });
    }

    let mut total_bytes = 0usize;
    let mut keys: Vec<&String> = files.keys().collect();
    keys.sort();

    for path in keys {
        if path.contains("..") || path.contains('\0') || path.starts_with('/') || path.contains('\\')
        {
            return Err(ValidationError {
                error: format!("Invalid file path: {path}"),
                recovery: format!("Use only whitelisted paths: {}.", ALLOWED_PATHS.join(", ")),
            });
        }
        if !ALLOWED_PATHS.contains(&path.as_str()) {
            return Err(ValidationError {
                error: format!("Disallowed file path: {path}"),
                recovery: format!("Allowed paths are: {}.", ALLOWED_PATHS.join(", ")),
            });
        }

        let content = &files[path];
        if content.contains('\0') {
            return Err(ValidationError {
                error: format!("File {path} contains a NUL byte."),
                recovery: "Remove binary or NUL characters and submit plain UTF-8 source text."
                    .to_string(),
            });
        }

        total_bytes = total_bytes.saturating_add(content.len());
        if total_bytes > MAX_TOTAL_BYTES {
            return Err(ValidationError {
                error: format!(
                    "Total payload exceeds {MAX_TOTAL_BYTES} bytes ({total_bytes} bytes received)."
                ),
                recovery: "Trim comments or split unnecessary code to stay within 32 KiB total."
                    .to_string(),
            });
        }

        if let Some(hit) = find_forbidden_pattern(content) {
            return Err(ValidationError {
                error: format!("Forbidden construct detected in {path}: {hit}"),
                recovery: "Remove FFI, file-embedding macros, or unsafe compiler bypass flags and retry."
                    .to_string(),
            });
        }
    }

    Ok(())
}

fn find_forbidden_pattern(content: &str) -> Option<&'static str> {
    // Check direct forbidden substrings first.
    const LITERALS: &[&str] = &[
        "#[link",
        "include_bytes!",
        "include_str!",
        "--allow-holes",
        "--allow-native-ext",
    ];
    for pat in LITERALS {
        if content.contains(pat) {
            return Some(pat);
        }
    }

    // Check `extern "C"` allowing optional whitespace between `extern` and `"C"`.
    if contains_extern_c(content) {
        return Some("extern \"C\"");
    }

    // Check `#[ link` with whitespace after `[`.
    if contains_attr_link(content) {
        return Some("#[link");
    }

    None
}

fn contains_extern_c(content: &str) -> bool {
    let bytes = content.as_bytes();
    let needle = b"extern";
    let mut i = 0;
    while i + needle.len() <= bytes.len() {
        if &bytes[i..i + needle.len()] == needle {
            let prev_is_ident = i > 0
                && (bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
            if !prev_is_ident {
                let mut j = i + needle.len();
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j + 3 <= bytes.len()
                    && (&bytes[j..j + 3] == b"\"C\"" || &bytes[j..j + 3] == b"'C'")
                {
                    return true;
                }
                if j + 2 <= bytes.len() && &bytes[j..j + 2] == b"\"C" {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn contains_attr_link(content: &str) -> bool {
    let mut rest = content;
    while let Some(pos) = rest.find("#[") {
        let after = rest[pos + 2..].trim_start();
        if after.starts_with("link") {
            let rem = &after[4..];
            if rem.is_empty()
                || rem.starts_with('(')
                || rem.starts_with(']')
                || rem.starts_with('_')
                || rem.starts_with(|c: char| c.is_ascii_whitespace())
            {
                return true;
            }
        }
        rest = &rest[pos + 2..];
    }
    false
}

pub fn compute_cache_key(
    rattle_commit: &str,
    mode: ExecutionMode,
    dialect: Dialect,
    files: &HashMap<String, String>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(rattle_commit.as_bytes());
    hasher.update(b"\0");
    hasher.update(mode.as_str().as_bytes());
    hasher.update(b"\0");
    hasher.update(dialect.as_str().as_bytes());

    let mut keys: Vec<&String> = files.keys().collect();
    keys.sort();
    for path in keys {
        hasher.update(b"\0");
        hasher.update(path.as_bytes());
        hasher.update(b"\0");
        hasher.update(files[path].as_bytes());
    }

    hex::encode(hasher.finalize())
}

pub fn compute_share_hash(
    mode: ExecutionMode,
    dialect: Dialect,
    files: &HashMap<String, String>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(mode.as_str().as_bytes());
    hasher.update(b"\0");
    hasher.update(dialect.as_str().as_bytes());

    let mut keys: Vec<&String> = files.keys().collect();
    keys.sort();
    for path in keys {
        hasher.update(b"\0");
        hasher.update(path.as_bytes());
        hasher.update(b"\0");
        hasher.update(files[path].as_bytes());
    }

    hex::encode(hasher.finalize())
}

pub fn validate_mode_files(
    mode: ExecutionMode,
    files: &HashMap<String, String>,
) -> Result<(), ValidationError> {
    match mode {
        ExecutionMode::ProveAndRun | ExecutionMode::FastRun => {
            if !files.contains_key("src/main.rt") {
                return Err(ValidationError {
                    error: "Prove & Run and Fast Run require src/main.rt.".to_string(),
                    recovery: "Switch mode to AnTT Check for standalone .antt proofs, or select a Rattle (.rt) demo.".to_string(),
                });
            }
        }
        ExecutionMode::AnttCheck => {
            if !files.contains_key("main.antt") && !files.contains_key("src/main.rt") {
                return Err(ValidationError {
                    error: "AnTT Check requires main.antt or src/main.rt.".to_string(),
                    recovery: "Provide a standalone main.antt proof or a Rattle crate with src/main.rt.".to_string(),
                });
            }
        }
    }
    Ok(())
}

pub fn is_safe_job_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one_file(path: &str, content: &str) -> HashMap<String, String> {
        let mut m = HashMap::new();
        m.insert(path.to_string(), content.to_string());
        m
    }

    #[test]
    fn accepts_valid_whitelisted_files() {
        let mut m = one_file("src/main.rt", "fn main() {}");
        m.insert("specs/Lib.antt".to_string(), "abbrev x : ℕ := 0".to_string());
        m.insert("proofs/Lib.antt".to_string(), "theorem t : x ≡ 0".to_string());
        assert!(validate_files(&m).is_ok());
    }

    #[test]
    fn accepts_standalone_main_antt() {
        let m = one_file("main.antt", "inductive Bag : Type");
        assert!(validate_files(&m).is_ok());
    }

    #[test]
    fn rejects_path_traversal_and_unknown_files() {
        assert!(validate_files(&one_file("../etc/passwd", "x")).is_err());
        assert!(validate_files(&one_file("src/evil.rs", "x")).is_err());
        assert!(validate_files(&one_file("/etc/passwd", "x")).is_err());
    }

    #[test]
    fn rejects_forbidden_constructs() {
        for bad in [
            "extern \"C\" { fn system(); }",
            "extern   \"C\" fn foo() {}",
            "#[link(name = \"c\")]",
            "#[ link_section = \".text\"]",
            "const X: &[u8] = include_bytes!(\"/etc/passwd\");",
            "const S: &str = include_str!(\"/etc/passwd\");",
            "// flag --allow-holes",
            "// flag --allow-native-ext",
        ] {
            let res = validate_files(&one_file("src/main.rt", bad));
            assert!(res.is_err(), "expected rejection for: {bad}");
        }
    }

    #[test]
    fn rejects_oversized_payload() {
        let big = "a".repeat(MAX_TOTAL_BYTES + 1);
        assert!(validate_files(&one_file("src/main.rt", &big)).is_err());
    }

    #[test]
    fn cache_key_is_deterministic_and_sorted() {
        let mut a = HashMap::new();
        a.insert("src/main.rt".to_string(), "fn main() {}".to_string());
        a.insert("specs/Lib.antt".to_string(), "spec".to_string());

        let mut b = HashMap::new();
        b.insert("specs/Lib.antt".to_string(), "spec".to_string());
        b.insert("src/main.rt".to_string(), "fn main() {}".to_string());

        assert_eq!(
            compute_cache_key("3237c14", ExecutionMode::ProveAndRun, Dialect::Rattle, &a),
            compute_cache_key("3237c14", ExecutionMode::ProveAndRun, Dialect::Rattle, &b),
        );
        assert_ne!(
            compute_cache_key("3237c14", ExecutionMode::ProveAndRun, Dialect::Rattle, &a),
            compute_cache_key("3237c14", ExecutionMode::FastRun, Dialect::Rattle, &a),
        );
    }

    #[test]
    fn validates_mode_file_combinations() {
        let rt = one_file("src/main.rt", "fn main() {}");
        let antt = one_file("main.antt", "x : Type 0");
        let specs_only = one_file("specs/Lib.antt", "abbrev x : ℕ");

        assert!(validate_mode_files(ExecutionMode::ProveAndRun, &rt).is_ok());
        assert!(validate_mode_files(ExecutionMode::FastRun, &rt).is_ok());
        assert!(validate_mode_files(ExecutionMode::AnttCheck, &rt).is_ok());

        assert!(validate_mode_files(ExecutionMode::ProveAndRun, &antt).is_err());
        assert!(validate_mode_files(ExecutionMode::FastRun, &antt).is_err());
        assert!(validate_mode_files(ExecutionMode::AnttCheck, &antt).is_ok());

        assert!(validate_mode_files(ExecutionMode::AnttCheck, &specs_only).is_err());
    }
}
