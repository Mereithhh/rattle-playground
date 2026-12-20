#!/usr/bin/env python3
"""Build and validate content/lessons.json from content/sources/.

Usage:
    python3 content/build_bundle.py          # Build & write content/lessons.json
    python3 content/build_bundle.py --check  # Validate sources & ensure lessons.json is up to date
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
SOURCES_DIR = ROOT / "sources"
OUT_FILE = ROOT / "lessons.json"

RATTLE_COMMIT = "3237c14"
SCHEMA_VERSION = 1
MAX_TOTAL_BYTES = 32 * 1024
ALLOWED_PATHS = ("src/main.rt", "specs/Lib.antt", "proofs/Lib.antt", "main.antt")
ALLOWED_MODES = ("prove_and_run", "fast_run", "antt_check")
ALLOWED_DIALECTS = ("rattle", "rust")
ALLOWED_VISUAL_KINDS = ("none", "platformer", "ppm", "life", "telemetry")
ALLOWED_VERDICTS = ("proved", "unproved_ok", "proof_failed")

BANNED_LITERALS = (
    "#[link",
    "include_bytes!",
    "include_str!",
    "--allow-holes",
    "--allow-native-ext",
)
EXTERN_C_RE = re.compile(r'(?<![A-Za-z0-9_])extern\s*(?:"C"|\'C\'|"C)')
ATTR_LINK_RE = re.compile(r"#\[\s*link(?:[(_\s\]]|$)")

REQUIRED_FIELDS = (
    "id",
    "kind",
    "order",
    "title",
    "subtitle",
    "category",
    "mode",
    "dialect",
    "visual_kind",
    "playable",
    "prompt_md",
    "break_it_challenge",
    "files",
    "expected_verdict",
    "source_ref",
)


def find_forbidden(text: str) -> str | None:
    for lit in BANNED_LITERALS:
        if lit in text:
            return lit
    if EXTERN_C_RE.search(text):
        return 'extern "C"'
    if ATTR_LINK_RE.search(text):
        return "#[link"
    return None


def load_folder_files(folder: Path) -> dict[str, str]:
    if not folder.is_dir():
        raise ValueError(f"Source folder not found: {folder}")
    files: dict[str, str] = {}
    for path in sorted(folder.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(folder).as_posix()
        raw = path.read_bytes()
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"{folder.name}/{rel}: invalid UTF-8: {exc}") from exc
        files[rel] = text
    return files


def validate_files(entry_id: str, files: dict[str, str]) -> int:
    if not files:
        raise ValueError(f"{entry_id}: files map is empty")
    total_bytes = 0
    for rel, content in files.items():
        if ".." in rel or "\0" in rel or rel.startswith("/") or "\\" in rel:
            raise ValueError(f"{entry_id}: invalid path {rel!r}")
        if rel not in ALLOWED_PATHS:
            raise ValueError(
                f"{entry_id}: disallowed path {rel!r}; allowed: {ALLOWED_PATHS}"
            )
        if "\0" in content:
            raise ValueError(f"{entry_id}/{rel}: contains NUL byte")
        hit = find_forbidden(content)
        if hit is not None:
            raise ValueError(f"{entry_id}/{rel}: forbidden construct {hit!r}")
        total_bytes += len(content.encode("utf-8"))
    if total_bytes > MAX_TOTAL_BYTES:
        raise ValueError(
            f"{entry_id}: total size {total_bytes} exceeds {MAX_TOTAL_BYTES} bytes"
        )
    return total_bytes


def validate_entry(entry: dict[str, Any]) -> int:
    eid = entry.get("id", "<missing-id>")
    for field in REQUIRED_FIELDS:
        if field not in entry:
            raise ValueError(f"{eid}: missing required field {field!r}")
    if not isinstance(entry["id"], str) or not entry["id"]:
        raise ValueError(f"{eid}: id must be non-empty string")
    if entry["kind"] not in ("lesson", "demo"):
        raise ValueError(f"{eid}: invalid kind {entry['kind']!r}")
    if not isinstance(entry["order"], int) or entry["order"] < 1:
        raise ValueError(f"{eid}: order must be positive int")
    if entry["mode"] not in ALLOWED_MODES:
        raise ValueError(f"{eid}: invalid mode {entry['mode']!r}")
    if entry["dialect"] not in ALLOWED_DIALECTS:
        raise ValueError(f"{eid}: invalid dialect {entry['dialect']!r}")
    if entry["visual_kind"] not in ALLOWED_VISUAL_KINDS:
        raise ValueError(f"{eid}: invalid visual_kind {entry['visual_kind']!r}")
    if not isinstance(entry["playable"], bool):
        raise ValueError(f"{eid}: playable must be bool")
    if entry["expected_verdict"] not in ALLOWED_VERDICTS:
        raise ValueError(f"{eid}: invalid expected_verdict {entry['expected_verdict']!r}")
    for text_field in ("title", "subtitle", "category", "prompt_md", "break_it_challenge", "source_ref"):
        if not isinstance(entry[text_field], str) or not entry[text_field].strip():
            raise ValueError(f"{eid}: {text_field} must be non-empty string")

    total_bytes = validate_files(eid, entry["files"])

    patch = entry.get("break_it_patch")
    if entry["kind"] == "lesson" and patch is None:
        raise ValueError(f"{eid}: lessons must include break_it_patch")
    if patch is not None:
        if not isinstance(patch, dict):
            raise ValueError(f"{eid}: break_it_patch must be an object")
        for key in ("file", "target", "replacement"):
            if key not in patch or not isinstance(patch[key], str):
                raise ValueError(f"{eid}: break_it_patch.{key} must be a string")
        pfile = patch["file"]
        target = patch["target"]
        replacement = patch["replacement"]
        if pfile not in entry["files"]:
            raise ValueError(f"{eid}: break_it_patch.file {pfile!r} not in files")
        if not target:
            raise ValueError(f"{eid}: break_it_patch.target must be non-empty")
        if target == replacement:
            raise ValueError(f"{eid}: break_it_patch replacement equals target")
        content = entry["files"][pfile]
        count = content.count(target)
        if count != 1:
            raise ValueError(
                f"{eid}: break_it_patch target matched {count} times in {pfile} (expected exactly 1)"
            )
        patched_files = dict(entry["files"])
        patched_files[pfile] = content.replace(target, replacement, 1)
        validate_files(f"{eid}[patched]", patched_files)

    if entry["mode"] == "antt_check" and "main.antt" not in entry["files"]:
        raise ValueError(f"{eid}: antt_check mode requires main.antt")
    if entry["mode"] != "antt_check" and "src/main.rt" not in entry["files"]:
        raise ValueError(f"{eid}: {entry['mode']} mode requires src/main.rt")

    return total_bytes


LESSON_SPECS: list[dict[str, Any]] = [
    {
        "id": "rust-dialect",
        "order": 1,
        "folder": "lessons/01-rust-dialect",
        "title": "Rust, Automatically Proven Safe",
        "subtitle": "Zero contracts, full memory safety via #![dialect(Rust)]",
        "category": "tour",
        "mode": "prove_and_run",
        "dialect": "rust",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/tests/first_programs/word_frequency/src/main.rt",
        "prompt_md": (
            "Add `#![dialect(Rust)]` at the top of a familiar Rust file and Rattle "
            "automatically proves memory safety — no contracts, no `proofs/` folder.\n\n"
            "In the Rust dialect, integer overflow and out-of-bounds indices panic cleanly "
            "(aborting via `SIGILL`) instead of triggering undefined behavior. "
            "Compare **Prove & Run** against **Fast Run (`--unproved`)** to feel the "
            "difference between a checked build and an unchecked one."
        ),
        "break_it_challenge": (
            "Introduce an out-of-bounds index (`words[99]`). Rust dialect still proves "
            "the program memory-safe — because the panic is well-defined! Plain Rattle "
            "(next lesson) forbids panics statically instead."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": 'println!("Words: {}", words.len());',
            "replacement": 'println!("Words: {}", words[99].len());',
        },
    },
    {
        "id": "contracts-total",
        "order": 2,
        "folder": "lessons/02-contracts-total",
        "title": "Contracts & Total Functions",
        "subtitle": "Eliminate panics and division-by-zero with #[total], requires, ensures",
        "category": "tour",
        "mode": "prove_and_run",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/docs/GUIDE.md",
        "prompt_md": (
            "Drop `#![dialect(Rust)]` to enter **plain Rattle**. Now arithmetic overflow, "
            "division by zero, and out-of-bounds indexing are not runtime checks — "
            "they are **mathematical proof obligations**.\n\n"
            "Mark a function `#[total]` to guarantee it never panics, never performs IO, "
            "and always terminates. Preconditions go in `requires { ... }`; "
            "postconditions reference the return value as `result` inside `ensures { ... }`. "
            "Notice the AnTT syntax: `≡`, `≥`, `≤`, `×` (and), `⊎` (or)."
        ),
        "break_it_challenge": (
            "Weaken `safe_div`'s precondition from `d > 0` to `d ≥ 0` and click "
            "**Prove & Run**. The checker rejects potential division by zero before emitting a binary."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "requires { d > 0 }",
            "replacement": "requires { d ≥ 0 }",
        },
    },
    {
        "id": "bounds-elimination",
        "order": 3,
        "folder": "lessons/03-bounds-elimination",
        "title": "Zero-Cost Bounds Elimination",
        "subtitle": "Prove index safety once, inspect branch-free x86-64 O3 assembly",
        "category": "tour",
        "mode": "prove_and_run",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/library/core/src/slice.rt",
        "prompt_md": (
            "In ordinary Rust, `data[index]` emits a runtime length comparison and a "
            "panic branch unless LLVM manages to prove it away.\n\n"
            "In Rattle, `requires { index < length data.now }` shifts that obligation to "
            "callers at compile time. Open the **x86-64 O3 ASM** tab after running and "
            "notice there is **no bounds-check panic path** in `read_at`."
        ),
        "break_it_challenge": (
            "Change `<` to `≤` in `read_at`'s precondition — a classic off-by-one bug — "
            "and watch the prover immediately reject the slice access."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "requires { index < length data.now }",
            "replacement": "requires { index ≤ length data.now }",
        },
    },
    {
        "id": "old-and-new",
        "order": 4,
        "folder": "lessons/04-old-and-new",
        "title": "Mutable State: .old vs .new",
        "subtitle": "Conservation invariants across &mut references",
        "category": "tour",
        "mode": "prove_and_run",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/docs/GUIDE.md",
        "prompt_md": (
            "How do you specify a function that mutates state? Rattle models `&mut` "
            "references with two snapshots: `x.old` (value on entry) and `x.new` "
            "(value when the borrow ends).\n\n"
            "`impl Model for Account` maps each `Account` struct to a mathematical natural "
            "number `ℕ`, letting `transfer` state conservation in a single line: "
            "`from.new + to.new ≡ from.old + to.old`."
        ),
        "break_it_challenge": (
            "Comment out `to.cents += amount;` so money disappears on transfer. "
            "The conservation invariant fails proof checking immediately."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "    to.cents += amount;",
            "replacement": "    // to.cents += amount;  // Bug: money lost in transit",
        },
    },
    {
        "id": "antt-specs",
        "order": 5,
        "folder": "lessons/05-antt-specs",
        "title": "Writing Specs in AnTT",
        "subtitle": "Separate code (src/main.rt), specs (specs/Lib.antt), and proofs (proofs/Lib.antt)",
        "category": "tour",
        "mode": "prove_and_run",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/tests/programs/separate/a",
        "prompt_md": (
            "Contracts can only call pure definitions from `specs/Lib.antt`, never Rattle "
            "functions. Keeping implementation, specification, and proof in separate files "
            "means a reviewer only needs to audit `src/main.rt` and `specs/Lib.antt` — "
            "AnTT checks `proofs/Lib.antt` mechanically.\n\n"
            "Inspect all three tabs: `max` uses `specs.larger`, while `proofs/Lib.antt` "
            "closes both branches with the `grind_qf` tactic."
        ),
        "break_it_challenge": (
            "Flip `larger` in `specs/Lib.antt` from `cond (ltb x y) y x` to "
            "`cond (ltb x y) x y` (defining `min` instead of `max`). "
            "The untouched implementation immediately fails against the new spec."
        ),
        "break_it_patch": {
            "file": "specs/Lib.antt",
            "target": "larger x y = cond (ltb x y) y x",
            "replacement": "larger x y = cond (ltb x y) x y",
        },
    },
    {
        "id": "verified-unsafe",
        "order": 6,
        "folder": "lessons/06-verified-unsafe",
        "title": "Verifying unsafe Code",
        "subtitle": "Prove raw pointer store/load with separation logic in proofs/Lib.antt",
        "category": "tour",
        "mode": "prove_and_run",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/tests/programs/operations",
        "prompt_md": (
            "In Rust, `unsafe` is an unchecked promise to the compiler. In Rattle, "
            "`unsafe` marks where automated reasoning stops and **separation-logic "
            "verification begins**.\n\n"
            "Here `main` takes a raw pointer's address, rebuilds provenance with `with_addr`, "
            "stores `7`, and loads it back. Open `proofs/Lib.antt` to read the MIR-level "
            "separation-logic script (`reserving`, `storing`, `loading`, `releasing`) "
            "that proves `result ≡ 7`."
        ),
        "break_it_challenge": (
            "Change the stored byte from `7` to `8` while keeping `ensures { result ≡ 7 }`. "
            "The proof script refuses to close the postcondition."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "store(with_addr(start, address), 7);",
            "replacement": "store(with_addr(start, address), 8);",
        },
    },
    {
        "id": "trust-boundary",
        "order": 7,
        "folder": "lessons/07-trust-boundary",
        "title": "Reading the Trust Boundary",
        "subtitle": "Audit #[unconfined] IO, verdict.axioms, and real THREAT_MODEL.md caveats",
        "category": "tour",
        "mode": "prove_and_run",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/docs/THREAT_MODEL.md",
        "prompt_md": (
            "A serious verifier is honest about what it proves and what it assumes. "
            "Rattle isolates IO behind `#[unconfined]` and prints every assumed axiom "
            "in `verdict.axioms` (pure programs use **0 axioms**).\n\n"
            "Key caveats from `THREAT_MODEL.md`: a stack overflow silently aborts with "
            "`SIGTRAP` (satisfying any contract), heap exhaustion aborts unless using "
            "`try_` methods, and AnTT's kernel, the front-end lowering, and x86/Linux "
            "models remain part of the trusted base."
        ),
        "break_it_challenge": (
            "Remove `#[unconfined]` from `fn main()`. Calling `println!` without "
            "explicit IO permission is rejected statically."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "#[unconfined]\nfn main()",
            "replacement": "fn main()",
        },
    },
]

DEMO_SPECS: list[dict[str, Any]] = [
    {
        "id": "rattle-jump",
        "order": 1,
        "folder": "demos/01-rattle-jump",
        "title": "Rattle Jump",
        "subtitle": "Playable 24x12 verified side-scroller with coins, spikes, and patrol hazard",
        "category": "game",
        "mode": "prove_and_run",
        "dialect": "rust",
        "visual_kind": "platformer",
        "playable": True,
        "controls": ["L", "R", "J", "N", "RESET", "Q"],
        "expected_verdict": "proved",
        "source_ref": "docs/SPEC.md#14",
        "prompt_md": (
            "A Mario-inspired 24x12 platformer written in `#![dialect(Rust)]` Rattle. "
            "Every grid lookup routes through a bounds-safe `clamp_index` helper.\n\n"
            "Default execution replays a scripted **7/7 coin victory run** (50 frames) "
            "using the `@FRAME 24 12` protocol. Click **Play Live** to take direct "
            "keyboard control (`A`/`D` or `←`/`→` move, `W`/`Space` jump, `R` reset)."
        ),
        "break_it_challenge": (
            "Lower `JUMP_TICKS` from `4` to `2` and watch the hero fail to clear the "
            "spike pit and copper brick ledge during the scripted replay."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "const JUMP_TICKS: i32 = 4;",
            "replacement": "const JUMP_TICKS: i32 = 2;",
        },
    },
    {
        "id": "symbolic-math",
        "order": 2,
        "folder": "demos/08-symbolic-math",
        "title": "Symbolic Math Proofs (AnTT)",
        "subtitle": "Inductive theorems (∀ n : ℕ, 2n ≡ n + n) & cubical path algebra in <300ms",
        "category": "proof",
        "mode": "antt_check",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "antt/lib/src/Nat.antt",
        "prompt_md": (
            "Runs **AnTT** directly on pure mathematical theorems using **0 axioms** and no native binary.\n\n"
            "Proves universal induction (`double_eq_add : (n : ℕ) → double n ≡ n + n`), "
            "equational path composition (`∙`, `sym`, `ap` in `add_reverse`), and normalizes "
            "`sum_odd 5 ≡ 25` (`1 + 3 + 5 + 7 + 9 = 5²`)."
        ),
        "break_it_challenge": (
            "Change the expected sum from `25` to `26` in `sum_odd_5` and click **Check AnTT** "
            "to see the kernel reject the false equation."
        ),
        "break_it_patch": {
            "file": "main.antt",
            "target": "sum_odd_5 : sum_odd 5 ≡ 25",
            "replacement": "sum_odd_5 : sum_odd 5 ≡ 26",
        },
    },
    {
        "id": "ray-tracer",
        "order": 3,
        "folder": "demos/02-ray-tracer",
        "title": "Verified Ray Tracer",
        "subtitle": "3 lit spheres on a checkerboard floor emitted as @PPM 96 64 P3",
        "category": "graphics",
        "mode": "prove_and_run",
        "dialect": "rust",
        "visual_kind": "ppm",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "docs/SPEC.md#14",
        "prompt_md": (
            "A self-contained ray tracer emitting `@PPM 96 64` ASCII P3 RGB values "
            "directly to stdout. Renders burnished-copper, emerald-jade, and slate-chrome "
            "spheres with hard shadows, Phong specular highlights, a checkerboard floor, "
            "and horizon fog.\n\n"
            "Tweak `CAM_X`, `SUN_X`, or `SPHERE_R` at the top of `src/main.rt` and re-run."
        ),
        "break_it_challenge": (
            "Shift the sun to the opposite side (`SUN_X = -3.5`) or shrink the hero "
            "sphere (`SPHERE_R = 0.55`) to flip the shadows and reflections."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "const SUN_X: f64 = 3.5;",
            "replacement": "const SUN_X: f64 = -3.5;",
        },
    },
    {
        "id": "game-of-life",
        "order": 4,
        "folder": "demos/03-game-of-life",
        "title": "Conway's Game of Life",
        "subtitle": "Toroidal 24x16 automaton with glider, beacon, blinker, and toad",
        "category": "simulation",
        "mode": "prove_and_run",
        "dialect": "rust",
        "visual_kind": "life",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/tests/first_programs/game_of_life/src/main.rt",
        "prompt_md": (
            "Adapted from Rattle's upstream `game_of_life` test program onto a toroidal "
            "24x16 grid. Emits 36 `@FRAME 24 16` frames with `gen=` and `pop=` telemetry "
            "tracking a glider, beacon, blinker, and toad oscillator."
        ),
        "break_it_challenge": (
            "Change the survival rule from `(true, 2) | (_, 3)` to `(true, 1) | (_, 3)` "
            "and watch the pattern explode across the torus."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "matches!((*cell, self.live_neighbors(r, c)), (true, 2) | (_, 3));",
            "replacement": "matches!((*cell, self.live_neighbors(r, c)), (true, 1) | (_, 3));",
        },
    },
    {
        "id": "lunar-lander",
        "order": 5,
        "folder": "demos/04-lunar-lander",
        "title": "Lunar Lander",
        "subtitle": "Powered descent telemetry with proportional braking pilot",
        "category": "simulation",
        "mode": "prove_and_run",
        "dialect": "rust",
        "visual_kind": "telemetry",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/tests/first_programs/lunar_lander/src/main.rt",
        "prompt_md": (
            "Adapted from Rattle's upstream `lunar_lander` test program using dynamic "
            "dispatch (`&mut dyn Pilot`). Emits `@TELEMETRY <tick> <alt> <vel> <fuel> "
            "<thrust> <status>` lines animating free-fall coasting, ignition burn, and "
            "a soft touchdown at ~1.4 m/s."
        ),
        "break_it_challenge": (
            "Delay ignition by lowering `BRAKE_ALT` from `52.0` to `25.0` and see the "
            "landing switch from `LANDED` to `CRASH`."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "const BRAKE_ALT: f64 = 52.0;",
            "replacement": "const BRAKE_ALT: f64 = 25.0;",
        },
    },
    {
        "id": "bank-transfer",
        "order": 6,
        "folder": "demos/05-bank-transfer",
        "title": "Bank Transfer",
        "subtitle": "Idiomatic Result error handling in Rust dialect",
        "category": "systems",
        "mode": "prove_and_run",
        "dialect": "rust",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/tests/first_programs/bank/src/main.rt",
        "prompt_md": (
            "Verbatim from `rattle/tests/first_programs/bank`. Shows custom `Display` "
            "and `std::error::Error` impls, `Result` propagation with `?`, and boxed "
            "trait objects — all proven memory-safe under `#![dialect(Rust)]` with zero contracts."
        ),
        "break_it_challenge": (
            "Swap the order of the destination existence check and debit inside "
            "`transfer` to notice why logical bugs still need Lesson 4's conservation contract."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "        self.account_mut(to)?;",
            "replacement": "        // Removed pre-flight check: now debit happens before checking destination",
        },
    },
    {
        "id": "verified-vec",
        "order": 7,
        "folder": "demos/06-verified-vec",
        "title": "Verified Vec",
        "subtitle": "Functional list specifications on std::vec::Vec push, pop, and len",
        "category": "systems",
        "mode": "prove_and_run",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "rattle/tests/programs/vec/vec/src/lib.rt",
        "prompt_md": (
            "Uses Rattle's standard-library `Vec<T>`, which models heap storage as a pure mathematical `List T`.\n\n"
            "Every `push` guarantees `self.new ≡ self.old ++ [ value ]`, and `pop` guarantees exact empty vs last-element behavior — so `push_three_and_pop` proves `result ≡ 2` statically."
        ),
        "break_it_challenge": (
            "Remove one `v.push(...)` call — the postcondition `ensures { result ≡ 2 }` catches the wrong length at compile time."
        ),
        "break_it_patch": {
            "file": "src/main.rt",
            "target": "    v.push(30);",
            "replacement": "    // v.push(30);  // Bug: only two pushes before pop",
        },
    },
    {
        "id": "antt-bag",
        "order": 8,
        "folder": "demos/07-antt-bag",
        "title": "Standalone AnTT: Cubical Bag",
        "subtitle": "Higher inductive type proof checked directly by AnTT",
        "category": "proof",
        "mode": "antt_check",
        "dialect": "rattle",
        "visual_kind": "none",
        "playable": False,
        "expected_verdict": "proved",
        "source_ref": "antt/README.md",
        "prompt_md": (
            "Runs **AnTT** standalone (`antt check`) without compiling a binary. "
            "Defines `Bag` as a Cartesian cubical **higher inductive type** with a path "
            "constructor `swap : x ∷ y ∷ xs ≡ y ∷ x ∷ xs`.\n\n"
            "The proof that `sum` respects reordering reduces in one line to "
            "`add_left_comm x y (sum xs) i`, and `unfolding sum` lets `refl` verify "
            "`sum (7 ∷ 8 ∷ 9 ∷ []) ≡ 24`."
        ),
        "break_it_challenge": (
            "Change `24` to `25` in the theorem `total` and re-run **AnTT Check** "
            "to watch the kernel reject the false equation."
        ),
        "break_it_patch": {
            "file": "main.antt",
            "target": "total : sum (7 ∷ 8 ∷ 9 ∷ []) ≡ 24",
            "replacement": "total : sum (7 ∷ 8 ∷ 9 ∷ []) ≡ 25",
        },
    },
]


def build_entries(specs: list[dict[str, Any]], kind: str) -> tuple[list[dict[str, Any]], list[tuple[str, int]]]:
    entries: list[dict[str, Any]] = []
    stats: list[tuple[str, int]] = []
    seen_ids: set[str] = set()

    for spec in specs:
        entry = {k: v for k, v in spec.items() if k != "folder"}
        entry["kind"] = kind
        entry["files"] = load_folder_files(SOURCES_DIR / spec["folder"])
        if entry["id"] in seen_ids:
            raise ValueError(f"Duplicate {kind} id: {entry['id']}")
        seen_ids.add(entry["id"])
        total_bytes = validate_entry(entry)
        entries.append(entry)
        stats.append((entry["id"], total_bytes))

    return entries, stats


def build_bundle() -> tuple[dict[str, Any], list[tuple[str, str, int]]]:
    lessons, l_stats = build_entries(LESSON_SPECS, "lesson")
    demos, d_stats = build_entries(DEMO_SPECS, "demo")

    if len(lessons) != 7:
        raise ValueError(f"Expected 7 lessons, got {len(lessons)}")
    if len(demos) != 8:
        raise ValueError(f"Expected 8 demos, got {len(demos)}")
    if demos[0]["id"] != "rattle-jump" or not demos[0]["playable"]:
        raise ValueError("demos[0] must be playable rattle-jump")

    bundle = {
        "schema_version": SCHEMA_VERSION,
        "rattle_commit": RATTLE_COMMIT,
        "lessons": lessons,
        "demos": demos,
    }
    stats = [("lesson", eid, sz) for eid, sz in l_stats] + [
        ("demo", eid, sz) for eid, sz in d_stats
    ]
    return bundle, stats


def main() -> int:
    parser = argparse.ArgumentParser(description="Build and validate content/lessons.json")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate sources and assert content/lessons.json matches without writing",
    )
    args = parser.parse_args()

    try:
        bundle, stats = build_bundle()
    except ValueError as exc:
        print(f"VALIDATION ERROR: {exc}", file=sys.stderr)
        return 1

    rendered = json.dumps(bundle, indent=2, ensure_ascii=False) + "\n"

    if args.check:
        if not OUT_FILE.is_file():
            print(f"ERROR: {OUT_FILE} does not exist. Run without --check first.", file=sys.stderr)
            return 1
        existing = OUT_FILE.read_text(encoding="utf-8")
        if existing != rendered:
            print(
                f"ERROR: {OUT_FILE} is out of date with content/sources/. Re-run build_bundle.py.",
                file=sys.stderr,
            )
            return 1
        print(f"OK: {OUT_FILE.name} verified ({len(bundle['lessons'])} lessons + {len(bundle['demos'])} demos, all patches & rules passed)")
    else:
        OUT_FILE.write_text(rendered, encoding="utf-8")
        print(f"WROTE: {OUT_FILE} ({len(rendered.encode('utf-8'))} bytes)")

    for kind, eid, sz in stats:
        print(f"  [{kind:6s}] {eid:20s} {sz:5d} B / {MAX_TOTAL_BYTES} B")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
