# Rattle Playground

An interactive cloud workbench, 10-minute guided tour, and playable verified demos for [Anthropic's Rattle](https://github.com/anthropics/rattle) — a Rust-like, dependently-typed language with end-to-end proofs down to x86-64 O3 machine code.

> **Independent community project.** Not affiliated with or endorsed by Anthropic. Rattle is an unaudited research preview.

- Live site: **https://rattle.mereith.dev** *(deploying)*
- Specification: [`docs/SPEC.md`](docs/SPEC.md)
- License: [Apache 2.0](LICENSE)

## Repository Layout

- `server/` — Rust (Axum + Tokio + SQLite) API orchestrator, SSE job streaming, live WebSocket game runner, and sandboxed execution engine.
- `web/` — React 19 + TypeScript + Vite + Monaco Editor workbench and visual canvas renderers (platformer, ray tracer, Game of Life, Lunar Lander).
- `content/` — 7-lesson interactive tour, playable/visual demos, and `"Break It"` proof challenges.
- `infra/` — Isolated VM bootstrap scripts, read-only artifact export, `nsjail`/`bwrap` sandbox configs, cache prewarming, security penetration tests, and systemd unit.
