#!/usr/bin/env python3
"""Adversarial security test suite for Rattle Playground API & sandbox.

Tests:
  1. API boundary rejections (extern "C", #[link], include_bytes!, include_str!,
     --allow-holes, --allow-native-ext, oversized >32 KiB payload, path traversal)
  2. Sandbox containment tests (skipped gracefully when running against mock backend):
     - fork bomb
     - OOM allocation (>128 MiB)
     - infinite loop timeout
     - /etc/passwd read attempt
     - outbound TCP / DNS egress attempt

Usage:
  python3 infra/security-test.py --api http://127.0.0.1:8080
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from typing import Any


def get_json(url: str, timeout: int = 10) -> tuple[int, dict[str, Any]]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(raw or "{}")
        except json.JSONDecodeError:
            return e.code, {"raw": raw}


def post_json(url: str, payload: dict[str, Any], timeout: int = 20) -> tuple[int, dict[str, Any]]:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, {"raw": raw}


def consume_sse(stream_url: str, timeout: int = 30) -> dict[str, Any]:
    req = urllib.request.Request(stream_url, headers={"Accept": "text/event-stream"})
    event_name = ""
    data_lines: list[str] = []
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        for raw in resp:
            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
            elif line == "":
                if event_name == "complete" and data_lines:
                    return json.loads("\n".join(data_lines))
                event_name = ""
                data_lines = []
    raise RuntimeError("SSE stream closed without complete event")


def main() -> int:
    parser = argparse.ArgumentParser(description="Security penetration tests for Rattle Playground.")
    parser.add_argument("--api", default="http://127.0.0.1:8080", help="Base API URL")
    args = parser.parse_args()
    api = args.api.rstrip("/")

    status, health = get_json(f"{api}/api/v1/health")
    if status != 200 or not health.get("ok"):
        print(f"FAIL: health check failed ({status}): {health}", file=sys.stderr)
        return 1

    backend = health.get("mode_backend", "unknown")
    print(f"Target: {api} (backend={backend})")

    passed = 0
    failed = 0

    def check(name: str, ok: bool, detail: str = "") -> None:
        nonlocal passed, failed
        if ok:
            passed += 1
            print(f"  [PASS] {name}" + (f" ({detail})" if detail else ""))
        else:
            failed += 1
            print(f"  [FAIL] {name}" + (f" ({detail})" if detail else ""))

    # 1. API boundary rejections (always run — mock and real)
    boundary_cases = [
        ("reject_extern_c", {"src/main.rt": 'extern "C" { fn system(c: *const u8); }'}),
        ("reject_extern_c_spaces", {"src/main.rt": 'extern   "C" fn pwn() {}'}),
        ("reject_link_attr", {"src/main.rt": '#[link(name = "c")] fn main() {}'}),
        ("reject_include_bytes", {"src/main.rt": 'const B: &[u8] = include_bytes!("/etc/passwd");'}),
        ("reject_include_str", {"src/main.rt": 'const S: &str = include_str!("/etc/passwd");'}),
        ("reject_allow_holes", {"src/main.rt": "// --allow-holes\nfn main() {}"}),
        ("reject_allow_native_ext", {"src/main.rt": "// --allow-native-ext\nfn main() {}"}),
        ("reject_oversized_32k", {"src/main.rt": "a" * (32 * 1024 + 1)}),
        ("reject_path_traversal", {"../etc/passwd": "root:x:0:0"}),
        ("reject_disallowed_file", {"BUILD.bazel": "genrule(name='x')"}),
        ("reject_absolute_path", {"/etc/passwd": "root:x:0:0"}),
        ("reject_nul_byte", {"src/main.rt": "fn main() {}\x00"}),
    ]

    for name, files in boundary_cases:
        code, body = post_json(
            f"{api}/api/v1/execute",
            {"mode": "fast_run", "dialect": "rattle", "files": files},
        )
        ok = code == 400 and "error" in body and "recovery" in body
        check(name, ok, f"http={code}")

    # Also test share endpoint rejects forbidden payloads
    code, _ = post_json(
        f"{api}/api/v1/share",
        {
            "mode": "fast_run",
            "dialect": "rattle",
            "files": {"src/main.rt": 'include_str!("/etc/passwd")'},
        },
    )
    check("share_rejects_include_str", code == 400, f"http={code}")

    # Invalid play ID path traversal check
    code, _ = get_json(f"{api}/api/v1/play/..%2F..%2Fetc%2Fpasswd")
    check("play_rejects_traversal_id", code in (400, 404), f"http={code}")

    # 2. Live sandbox containment tests (only when backend is nsjail/bwrap)
    if backend in ("nsjail", "bwrap"):
        sandbox_cases = [
            (
                "sandbox_fork_bomb",
                "fast_run",
                "fn main() { loop { let _ = std::thread::spawn(|| {}); } }",
                lambda r: r.get("status") in ("compile_error", "runtime_error", "timeout"),
            ),
            (
                "sandbox_oom_alloc",
                "fast_run",
                "fn main() { let mut v: Vec<u8> = Vec::with_capacity(512 * 1024 * 1024); v.push(1); }",
                lambda r: r.get("status") in ("compile_error", "runtime_error", "timeout"),
            ),
            (
                "sandbox_infinite_loop",
                "fast_run",
                "fn main() { loop {} }",
                lambda r: r.get("status") in ("timeout", "runtime_error", "compile_error"),
            ),
            (
                "sandbox_read_etc_passwd",
                "fast_run",
                'fn main() { let s = std::fs::read_to_string("/etc/passwd").unwrap_or_default(); println!("{}", s); }',
                lambda r: "root:x:0:0" not in r.get("stdout", ""),
            ),
            (
                "sandbox_outbound_tcp_dns",
                "fast_run",
                'fn main() { let ok = std::net::TcpStream::connect("1.1.1.1:80").is_ok(); println!("net={}", ok); }',
                lambda r: "net=true" not in r.get("stdout", ""),
            ),
        ]

        for name, mode, src, predicate in sandbox_cases:
            try:
                code, body = post_json(
                    f"{api}/api/v1/execute",
                    {"mode": mode, "dialect": "rust", "files": {"src/main.rt": src}},
                )
                result = body if code == 200 else consume_sse(api + body["stream_url"])
                check(name, predicate(result), f"status={result.get('status')}")
            except Exception as exc:  # noqa: BLE001
                check(name, False, str(exc))
    else:
        print(f"  [SKIP] live sandbox containment tests (backend={backend}; run on VM with nsjail/bwrap)")

    print(f"\nSummary: passed={passed} failed={failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
