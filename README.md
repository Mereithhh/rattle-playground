# Rattle Playground

An interactive cloud workbench, 10-minute guided tour, and playable verified demos for [Anthropic's Rattle](https://github.com/anthropics/rattle) — a Rust-like, dependently-typed language with end-to-end proofs down to x86-64 O3 machine code.

> **Independent community project.** Not affiliated with or endorsed by Anthropic. Upstream Rattle is an unaudited research preview.

- **Live site**: **https://rattle.mereith.dev**
- **Product & Engineering Spec**: [`docs/SPEC.md`](docs/SPEC.md)
- **License**: [Apache 2.0](LICENSE)

## Measured Performance (Real `rattle` `3237c14` inside `nsjail`, No Bazel)

| Mode | Cold Latency | Peak RSS | Cached Hit |
|---|---|---|---|
| **Fast Run (`--unproved`)** | ~45 ms compile + ~6 ms run | ~40 MiB | < 50 ms |
| **Prove & Run (`bodies → theorem → verdict`)** | ~3.9–10 s end-to-end | ~1.0 GiB | < 50 ms |
| **Standalone AnTT Check (`antt check`)** | ~260 ms | < 512 MiB | < 50 ms |

## What's Inside

- **Play & Demos** — Click once to compile, run, and interact with:
  - **Rattle Jump** (24×12 playable side-scroller with scripted replay & live WebSocket controls)
  - **Verified Ray Tracer** (3 lit spheres on a checkerboard floor rendered from `@PPM` P3 output)
  - **Conway's Game of Life** (toroidal 24×16 automaton animation)
  - **Lunar Lander** (powered descent physics telemetry viewport)
  - **Bank Transfer**, **Verified Vec**, and **Standalone AnTT Cubical `Bag` Proof**
- **10-Minute Interactive Tour** — 7 progressive lessons (`rust-dialect` → `contracts-total` → `bounds-elimination` → `old-and-new` → `antt-specs` → `verified-unsafe` → `trust-boundary`), all genuinely proved by `rattle`/`antt`, each with a one-click **"Try Break It"** challenge that fails verification.
- **Full Inspection Deck** — Visual / Play Canvas, Terminal Output, Proof Verdict & `verdict.axioms`, filtered x86-64 O3 Assembly, and clickable Diagnostics.
- **Dual Themes & Math Typography** — Dark (*Graphite Workbench*) and Light (*Daylight Drafting*), self-hosted `Geist`, `JetBrains Mono`, and `Noto Sans Math`.

## Security & Isolation Architecture (5 Layers)

Because upstream `anthropics/rattle` is explicitly unaudited, production enforces defense in depth:

1. **Cloudflare Edge** — Outbound-only Cloudflare Tunnel ingress (zero open public ports on host IP), WAF, and proxy protection.
2. **Dedicated KVM VM** — Isolated bridge (`vmbr2`), zero access to internal trusted networks, host management ports, or tailnet; hardware AVX2 passthrough.
3. **Ephemeral Per-Job Sandbox (`nsjail`)** — Fresh Linux namespaces, empty network namespace, unprivileged UID/GID, read-only immutable `/opt/rattle-ro/`, and disposable `tmpfs` workspace (neutralizes stale AnTT cache vulnerabilities).
4. **Two-Stage Split & Kernel Guardrails** — Separate compile/prove sandbox (`8 GiB` virt cap, `45s`/`10s` timeout) and run-only execution sandbox (`--disable_proc`, `256 MiB` virt cap, `pids=8`, `3s` timeout, `64 KiB` stdout cap).
5. **Input Lockdown** — Strict file path whitelist (`src/main.rt`, `specs/Lib.antt`, `proofs/Lib.antt`, `main.antt`), 32 KiB limit, rejects `extern "C"`, `#[link]`, `include_bytes!`, `include_str!`, `--allow-holes`, and `--allow-native-ext`.

All 19/19 checks in `infra/security-test.py` (14 API boundary + 5 live `nsjail` containment tests) pass against production.

## Local Quick Start (Mock Mode)

```bash
cd web && npm ci && npm run build && cd ..
python3 content/build_bundle.py --check
cd server && cargo build --release && cd ..
BIND_ADDR=127.0.0.1:8080 RATTLE_MOCK=1 STATIC_DIR=./web/dist CONTENT_FILE=./content/lessons.json \
  ./server/target/release/rattle-playground-server
```

## Repository Layout

- `server/` — Rust (Axum 0.7 + Tokio + bundled SQLite) API orchestrator, SSE job streaming, live WebSocket game runner, and `nsjail`/`bwrap` sandbox runner.
- `web/` — React 19 + TypeScript + Vite + Tailwind v4 + Monaco Editor workbench & HTML5 Canvas renderers.
- `content/` — 7 tour lessons, 7 demos, `build_bundle.py` validator, and compiled `lessons.json`.
- `infra/` — `export-ro-artifacts.sh`, `nsjail-*.cfg`, `prewarm-cache.py`, `security-test.py`, and `rattle-playground.service`.
