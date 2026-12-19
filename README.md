# Rattle Playground

An interactive cloud workbench, 10-minute guided tour, and playable verified demos for [Anthropic's Rattle](https://github.com/anthropics/rattle) — a Rust-like, dependently-typed language with end-to-end proofs down to x86-64 O3 machine code.

> **Independent community project.** Not affiliated with or endorsed by Anthropic. Upstream Rattle is an unaudited research preview.

- **Live site**: https://rattle.mereith.dev *(deploying after compiler bootstrap completes)*
- **Product & Engineering Spec**: [`docs/SPEC.md`](docs/SPEC.md)
- **License**: [Apache 2.0](LICENSE)

## What's Inside

- **Play & Demos** — Click once to compile, run, and interact with:
  - **Rattle Jump** (24×12 playable side-scroller with scripted replay & live WebSocket controls)
  - **Verified Ray Tracer** (3 lit spheres on a checkerboard floor rendered from `@PPM` P3 output)
  - **Conway's Game of Life** (toroidal 24×16 automaton animation)
  - **Lunar Lander** (powered descent physics telemetry viewport)
  - **Bank Transfer**, **Verified Vec**, and **Standalone AnTT Cubical `Bag` Proof**
- **10-Minute Interactive Tour** — 7 progressive lessons (`rust-dialect` → `contracts-total` → `bounds-elimination` → `old-and-new` → `antt-specs` → `verified-unsafe` → `trust-boundary`), each with a one-click **"Try Break It"** challenge to watch proof obligations fail.
- **Full Inspection Deck** — Visual / Play Canvas, Terminal Output, Proof Verdict & `verdict.axioms`, x86-64 O3 Assembly, and clickable Diagnostics.
- **Dual Themes & Math Typography** — Dark (*Graphite Workbench*) and Light (*Daylight Drafting*), self-hosted `Geist`, `JetBrains Mono`, and `Noto Sans Math` for crisp AnTT Unicode symbols (`≡ → × ⊎ ℕ ℤ ∗ ⊢ λ`).

## Security & Isolation Architecture (5 Layers)

Because upstream `anthropics/rattle` is explicitly unaudited, the production host enforces defense in depth:

1. **Cloudflare Edge** — Tunnel ingress (zero open public ports on host IP), WAF, rate limits.
2. **Dedicated KVM VM** — Isolated bridge (`vmbr2`), zero access to trusted internal networks, host management ports, or tailnet; hardware AVX2 passthrough.
3. **Ephemeral Per-Job Sandbox (`nsjail`)** — Fresh Linux namespaces, `--clone_newnet` zero network, unprivileged UID/GID, read-only immutable `/opt/rattle-ro/`, and disposable `tmpfs` workspace (neutralizes stale AnTT cache vulnerabilities).
4. **Two-Stage Split & Kernel Guardrails** — Separate compile/prove sandbox (`6 GiB` Proof / `1 GiB` Fast, `45s` / `10s` timeout) and run-only execution sandbox (`128 MiB` RAM, `pids=8`, `3s` timeout, `64 KiB` stdout cap, strict seccomp allowlist).
5. **Input Lockdown** — Strict file path whitelist (`src/main.rt`, `specs/Lib.antt`, `proofs/Lib.antt`, `main.antt`), 32 KiB limit, rejects `extern "C"`, `#[link]`, `include_bytes!`, `include_str!`, `--allow-holes`, and `--allow-native-ext`.

## Local Quick Start (Mock Mode)

```bash
# 1. Build frontend
cd web && npm ci && npm run build && cd ..

# 2. Validate content bundle
python3 content/build_bundle.py --check

# 3. Start backend with deterministic MockEngine
cd server && cargo build --release && cd ..
BIND_ADDR=127.0.0.1:8080 RATTLE_MOCK=1 STATIC_DIR=./web/dist CONTENT_FILE=./content/lessons.json \
  ./server/target/release/rattle-playground-server
```

Open `http://127.0.0.1:8080`. Run API security tests anytime with:

```bash
python3 infra/security-test.py --api http://127.0.0.1:8080
```

## Repository Layout

- `server/` — Rust (Axum 0.7 + Tokio + bundled SQLite) API orchestrator, SSE job streaming, live WebSocket game runner, and `nsjail`/`bwrap` sandbox runner.
- `web/` — React 19 + TypeScript + Vite + Tailwind v4 + Monaco Editor workbench & HTML5 Canvas renderers.
- `content/` — 7 tour lessons, 7 demos, `build_bundle.py` validator, and compiled `lessons.json`.
- `infra/` — `export-ro-artifacts.sh`, `nsjail-*.cfg`, `prewarm-cache.py`, `security-test.py`, and `rattle-playground.service`.
