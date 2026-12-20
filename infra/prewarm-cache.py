#!/usr/bin/env python3
"""Prewarm the Rattle Playground SQLite cache from content/lessons.json.

Sends every lesson, demo, example, and `break_it_patch` mutation to the local API
and consumes SSE streams until completion so cold visitors hit <50ms cache responses.

Usage:
  python3 infra/prewarm-cache.py --api http://127.0.0.1:8080 --content content/lessons.json
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


def post_json(url: str, payload: dict[str, Any], timeout: int = 30) -> tuple[int, dict[str, Any]]:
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
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code} from {url}: {body}") from e


def consume_sse(stream_url: str, timeout: int = 120) -> dict[str, Any]:
    req = urllib.request.Request(
        stream_url,
        headers={"Accept": "text/event-stream"},
        method="GET",
    )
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
    raise RuntimeError(f"SSE stream ended without complete event: {stream_url}")


def apply_patch(files: dict[str, str], patch: Any) -> dict[str, str] | None:
    """Supports dict replacement, {file, old, new}, or {files: {...}}."""
    if not patch:
        return None
    updated = copy.deepcopy(files)
    if isinstance(patch, dict):
        if "files" in patch and isinstance(patch["files"], dict):
            updated.update(patch["files"])
            return updated
        target_file = patch.get("file", "src/main.rt")
        if "content" in patch and isinstance(patch["content"], str):
            updated[target_file] = patch["content"]
            return updated
        if "target" in patch and "replacement" in patch and target_file in updated:
            src = updated[target_file]
            if patch["target"] in src:
                updated[target_file] = src.replace(patch["target"], patch["replacement"], 1)
                return updated
            return None
        if "old" in patch and "new" in patch and target_file in updated:
            src = updated[target_file]
            if patch["old"] in src:
                updated[target_file] = src.replace(patch["old"], patch["new"], 1)
                return updated
            return None
        # Direct map of path -> replacement content
        if all(isinstance(k, str) and isinstance(v, str) for k, v in patch.items()):
            updated.update(patch)
            return updated
    return None


def collect_items(doc: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    items: list[tuple[str, dict[str, Any]]] = []
    for section in ("lessons", "demos", "examples"):
        entries = doc.get(section)
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("files"), dict):
                continue
            item_id = entry.get("id") or entry.get("title") or "item"
            mode = entry.get("mode", "prove_and_run")
            dialect = entry.get("dialect", "rattle")
            base_files = entry["files"]

            items.append(
                (
                    f"{section}:{item_id}",
                    {
                        "mode": mode,
                        "dialect": dialect,
                        "files": base_files,
                        "include_asm": True,
                    },
                )
            )

            # Also warm fast_run for tour lessons
            if section == "lessons" and mode == "prove_and_run":
                items.append(
                    (
                        f"{section}:{item_id}[fast_run]",
                        {
                            "mode": "fast_run",
                            "dialect": dialect,
                            "files": base_files,
                            "include_asm": True,
                        },
                    )
                )

            # Also warm antt_check (theorem-only) for all prove_and_run .rt items
            if mode == "prove_and_run" and "src/main.rt" in base_files:
                items.append(
                    (
                        f"{section}:{item_id}[antt_check]",
                        {
                            "mode": "antt_check",
                            "dialect": dialect,
                            "files": base_files,
                            "include_asm": False,
                        },
                    )
                )

            # Warm break_it_patch mutation if present
            mutated = apply_patch(base_files, entry.get("break_it_patch"))
            if mutated is not None:
                items.append(
                    (
                        f"{section}:{item_id}[break_it]",
                        {
                            "mode": mode,
                            "dialect": dialect,
                            "files": mutated,
                            "include_asm": True,
                        },
                    )
                )
    return items


def main() -> int:
    parser = argparse.ArgumentParser(description="Prewarm Rattle Playground cache.")
    parser.add_argument("--api", default="http://127.0.0.1:8080", help="Base API URL")
    parser.add_argument("--content", default="content/lessons.json", help="Path to lessons.json")
    args = parser.parse_args()

    api_base = args.api.rstrip("/")
    content_path = Path(args.content)
    if not content_path.is_file():
        print(f"ERROR: content file not found: {content_path}", file=sys.stderr)
        return 1

    doc = json.loads(content_path.read_text(encoding="utf-8"))
    items = collect_items(doc)
    if not items:
        print(f"No runnable items found in {content_path}")
        return 0

    print(f"Prewarming {len(items)} cache entries against {api_base} ...")
    failed = 0
    for label, payload in items:
        try:
            code, body = post_json(f"{api_base}/api/v1/execute", payload)
            if code == 200:
                status = body.get("status", "?")
                print(f"  [HIT ] {label} -> {status}")
            elif code == 202:
                stream_url = api_base + body["stream_url"]
                done = consume_sse(stream_url)
                status = done.get("status", "?")
                print(f"  [WARM] {label} -> {status}")
            else:
                print(f"  [FAIL] {label} -> unexpected HTTP {code}")
                failed += 1
        except Exception as exc:  # noqa: BLE001
            print(f"  [ERR ] {label} -> {exc}")
            failed += 1

    print(f"Done. total={len(items)} failed={failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
