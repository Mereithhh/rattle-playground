# Rattle Playground — Product & Engineering Specification

> **Status**: Draft v1.0 for Owner Review & Agent Handoff  
> **Target URL**: `https://rattle.mereith.dev` *(Note: voice input said `meredith.dev`, which is parked on Afternic; corrected to owner's Cloudflare-managed domain `mereith.dev`)*  
> **Target Host**: `fb-us` (Proxmox VE 8.4.1, Utah) — dedicated isolated KVM VM on `vmbr2`  
> **Primary Audience**: Overseas developers (English-first) — Rust/systems engineers, PL/formal-methods researchers, and AI-coding practitioners  
> **Affiliation**: Independent open-source community project (Apache 2.0), explicitly **not affiliated with Anthropic**

---

## 1. Executive Summary & Positioning

### 1.1 The Opportunity
Anthropic open-sourced [`anthropics/rattle`](https://github.com/anthropics/rattle) on 2026-12-18 (UTC+8) as an unmaintained research preview (`19.4k+` stars within 48 hours). Despite massive developer curiosity, **almost no one can actually try it**:
- It only runs on **x86-64-v3 (AVX2) Linux**.
- Bootstrapping the compiler from source requires **32 GiB RAM and 4–6 hours**.
- There is **zero official or community web playground** today.

### 1.2 Product Vision
**Rattle Playground** is a zero-setup, visually refined cloud workbench and 10-minute interactive tour where any developer on macOS, Windows, or mobile can:
1. **Run real Rattle code in seconds** — both in fast `--unproved` mode and with **real machine-checked AnTT proofs**.
2. **Experience the "Aha!" moment of formal verification** — interactively break a `requires`/`ensures` contract and watch the proof checker reject a bug *mathematically* before a binary is even emitted.
3. **Inspect the full end-to-end story** — read the proof verdict & trusted axioms (`verdict.axioms`), view the generated verified **x86-64 O3 assembly** (seeing eliminated bounds checks), and share reproducible snippets via short URLs.

### 1.3 Non-Goals (MVP)
- Not a full cloud IDE for multi-crate repositories or arbitrary third-party dependencies.
- Not a production verification service (explicit disclaimer: Rattle itself is an unaudited research preview).
- No user accounts, login walls, or arbitrary FFI (`extern "C"`) execution in MVP.

---

## 2. Competitive & Ecosystem Research

### 2.1 Existing Rattle Ecosystem (Verified 2026-12-20)
| Project | What it does | Gap left open |
|---|---|---|
| `anthropics/rattle` | Upstream research preview (`Not maintained, not accepting contributions`). Includes `rattle/`, `antt/` (with `antt-lsp`), `x86-model/`. | Requires Linux + AVX2 + 32 GiB RAM + 4–6h bootstrap; zero web UI. |
| `nwnuyhs/rattle-docker` | Unofficial Docker build scripts. | Still requires local x86-64 Linux/AVX2 Docker host and large image pulls. |
| `Zdgsd/rattle-doctor`, `rattle-pm`, `SpecGuard`, `Rattle-Attest` | CLI check/lint/package prototypes. | Developer CLI scripts only; zero interactive onboarding or browser sandbox. |
| **Web Playgrounds for Rattle** | **None found** (GitHub & web search confirmed zero live playgrounds). | **Complete greenfield opportunity.** |

### 2.2 Best-in-Class Reference Playgrounds & Lessons Learned
| Reference | What they do best | Sandbox Architecture | What we adopt & improve |
|---|---|---|---|
| **Rust Playground** (`play.rust-lang.org`) | Frictionless Run/Test/ASM/MIR modes, instant GitHub Gist sharing, rock-solid defaults. | Pre-built nightly Docker images with precompiled crates; ephemeral container per job, air-gapped network. | Adopt precompiled stdlib artifacts + ASM view + permalink sharing; **greatly elevate UI visual polish**. |
| **Verus Playground** | Server-side formal verification for Rust-like code (`requires`/`ensures`), clean Rust/Axum backend. | Axum backend + air-gapped Docker containers with strict cgroup CPU/RAM/timeout caps. | Adopt Axum orchestrator + explicit verification status separation; add **real-time stage progress** so multi-second proofs feel alive. |
| **Lean 4 Web** (`live.lean-lang.org`) | Live proof state inspection (Infoview), clean tutorial integration. | Server-side daemon wrapped in `bubblewrap` (`bwrap`) namespaces + seccomp. | Adopt **lightweight per-job namespace sandbox (`nsjail`/`bwrap`)** inside a dedicated KVM VM, plus interactive theorem/goal diagnostics. |
| **Compiler Explorer** (`godbolt.org`) | Iconic side-by-side source ↔ x86-64 assembly inspection. | Ephemeral sandboxes (`nsjail`) + aggressive result caching. | Adopt **Verified x86-64 O3 Assembly tab** (highlight how `requires { index < length self.now }` removes runtime bounds-check branches!). |
| **Tour of Go / Rust by Example** | Structured 5–10 minute guided lessons that teach mental models, not just reference manuals. | Embedded runnable lessons. | Adopt a **7-lesson interactive tour**, each with an explicit **"Try Breaking the Proof"** prompt. |

---

## 3. Target User Journeys

### Journey 1: The 30-Second "Aha!" Moment (HN / X First-Time Visitor)
1. User opens `https://rattle.mereith.dev`. No marketing fluff wall — the **Workbench loads immediately** with **Lesson 1 / Quick Start** open.
2. User clicks **Prove & Run** (or `⌘/Ctrl + Enter`). Because presets are pre-cached by content hash, the verified result returns in **<100ms** with a crisp green **`PROVED · 0 AXIOMS`** verdict badge, program output, and x86-64 assembly.
3. The compact lesson prompt challenges the user: *"Try deleting `requires { index < length self.now }` or changing `<` to `<=`, then click **Prove & Run** again."*
4. User edits one line and clicks **Prove & Run**. A live SSE stepper traces `Queued → Contracts → Typing → Theorem` and halts with a clear **`PROOF FAILED`** diagnostic pinpointing the exact unproven obligation.
5. User immediately understands *what Rattle is* and *why it matters* in under 60 seconds.

### Journey 2: Deep Systems Inspection (Rust / PL Engineer)
1. User switches to **Lesson 3 (Zero-Cost Bounds Elimination)** or **Lesson 6 (Verified `unsafe`)**.
2. User inspects the right-hand **Inspection Deck**:
   - **Output**: Execution stdout/stderr + exit code.
   - **Proof Verdict**: Exact pipeline stages (`contracts`, `typing`, `theorem`, `verdict`), proof duration, and parsed `verdict.axioms` list (showing whether any trusted axioms or `#[unconfined]` IO permissions were used).
   - **x86-64 O3 ASM**: Disassembled verified native machine code (`objdump -d --demangle`) filtered to user symbols.
   - **Diagnostics**: Structured compiler & AnTT errors mapped to exact editor line/column squiggles.
3. User clicks **Compare Fast (`--unproved`) vs Proved** to see Rattle's speed/safety tradeoff firsthand.

### Journey 3: Sandbox Authoring & Viral Sharing
1. User opens **Freeform Sandbox** mode with multi-file tabs (`src/main.rt`, `specs/Lib.antt`, `proofs/Lib.antt`).
2. Types Unicode AnTT symbols effortlessly using LaTeX-style autocomplete (`\equiv` → `≡`, `\to` → `→`, `\times` → `×`, `\N` → `ℕ`, `\Z` → `ℤ`, `\vdash` → `⊢`).
3. Clicks **Share** → gets a permanent short link `https://rattle.mereith.dev/s/k7x9p2` (stored in SQLite, backed by content-addressed result cache) with a clean dynamic OpenGraph card for X / Hacker News / Discord.

---

## 4. Interactive Tutorial Curriculum ("A 10-Minute Tour of Rattle")

Every lesson is written in concise, sharp English, fits on one scrollable side-panel without walls of text, and includes a **1-line "Break It" challenge** + **Reset** button.

| # | Lesson Title | Core Concept Taught | Files | "Break It" Interactive Challenge |
|---|---|---|---|---|
| **1** | **Rust, Automatically Proven Safe** | `#![dialect(Rust)]`: ordinary Rust syntax (`Vec`, `String`, iterators) gets automatic memory-safety proofs with zero contracts. | `src/main.rt` | Switch mode to `Fast (--unproved)` vs `Prove & Run` to compare speed vs guarantees. |
| **2** | **Contracts & Total Functions** | `#[total]`, `requires`, `ensures` — proving a function never panics, always terminates, and meets its mathematical spec (e.g., `max` / `safe_div`). | `src/main.rt` | Change the return branch or weaken `requires { d > 0 }` and watch the proof checker reject division-by-zero statically. |
| **3** | **Zero-Cost Bounds Elimination** | Calling a bounds-free accessor with a proven index precondition; inspect the **x86-64 O3 ASM** tab to confirm zero panic/bounds-check branch. | `src/main.rt` | Change `index < len` to `index <= len` and observe the failed proof obligation. |
| **4** | **Mutable State: `.old` vs `.new`** | Reasoning about `&mut` state transitions (e.g., Bank `transfer` conservation of total balance, or bounded Stack `push`/`pop`). | `src/main.rt` | Subtract cents without crediting destination and watch the conservation `ensures` clause fail. |
| **5** | **Writing Specs in AnTT** | Separating implementation (`src/main.rt`) from mathematical vocabulary (`specs/Lib.antt` using `ℕ`, `≡`, `abbrev`). | `src/main.rt` + `specs/Lib.antt` | Edit the spec in `Lib.antt` and see `main.rt` immediately fail against the new specification. |
| **6** | **Verifying `unsafe` Code** | Unlike Rust (where `unsafe` is trusted), Rattle verifies raw pointer `store`/`load` via separation-logic proofs in `proofs/Lib.antt`. | `src/main.rt` + `proofs/Lib.antt` | Corrupt the stored value (`7` → `8`) while keeping `ensures { result ≡ 7 }` and see the proof script reject it. |
| **7** | **Reading the Trust Boundary** | Understanding `#[unconfined]` IO, `verdict.axioms`, and what Rattle proves vs trusts (stack/heap overflow caveats from `THREAT_MODEL.md`). | `src/main.rt` | Inspect the **Proof Verdict** tab to audit the exact axioms & permissions required by `println!`. |

**Curated Examples Gallery** (adapted from `rattle/tests/first_programs/` & `rattle/tests/programs/`):
- `Bank Transfer` (Rust dialect + error handling)
- `Word Frequency` (Iterators & `String` safety)
- `Verified Vec` (Functional specs on `push`/`pop`/`at`)
- `RPN Calculator` (Stack machine)
- `Standalone AnTT Cubical Proof` (Pure `.antt` mode — e.g. `Bag` higher inductive type from `antt/README.md`, showcasing AnTT directly in <1s!)

---

## 5. Product Feature Specification

### 5.1 Execution Modes
| Mode | Underlying Engine | Typical Latency | What It Produces |
|---|---|---|---|
| **Prove & Run** *(Default for Tour)* | Full Rattle proof pipeline (`contracts` → `typing` → `theorem` → `verdict` → O3 binary) + sandboxed execution | Cached: `<50ms` <br> Cold small crate: `~5–25s` *(benchmarked in M0)* | Verdict badge (`PROVED` / `FAILED`), `verdict.axioms`, execution stdout/stderr, x86-64 O3 disassembly, structured diagnostics |
| **Fast Run (`--unproved`)** | `rattle build --unproved` against precompiled O3 stdlib `.rti`/`.rts` + sandboxed execution | `~150–600ms` | Execution stdout/stderr, baseline/O3 assembly, compiler diagnostics + explicit amber banner: `UNPROVED BUILD — NO SAFETY GUARANTEES` |
| **AnTT Check** | Standalone `antt check` + `antt info --json` on `.antt` files | `~200ms–2s` | Admitted declarations, open holes/goals, normal forms, type diagnostics |

### 5.2 Feature Scope Matrix
- **P0 — Launch MVP**:
  - Split-pane Workbench: Collapsible **Tour & Examples** drawer (left) + **Monaco Code Editor** (center) + **Inspection Deck** (right: Output / Proof Verdict & Axioms / x86-64 ASM / Diagnostics).
  - Custom syntax highlighting (Monarch tokenizer) for both `.rt` (including embedded AnTT inside `requires { ... }` / `ensures { ... }` / `ghost { ... }`) and `.antt`.
  - LaTeX-style Unicode input assistant in Monaco (`\equiv` → `≡`, `\to` → `→`, `\times` → `×`, `\uplus` → `⊎`, `\N` → `ℕ`, `\Z` → `ℤ`, `\vdash` → `⊢`, `\ast` → `∗`, `\lambda` → `λ`).
  - Multi-file tab support (`src/main.rt`, optional `specs/Lib.antt`, optional `proofs/Lib.antt`).
  - Live SSE execution streaming (`Queued (pos N)` → `Contracts` → `Typing` → `Theorem` → `Verdict` → `Running`).
  - Content-addressed result caching + pre-warmed cache for all 7 lessons and gallery examples.
  - Short-link snippet sharing (`/s/:id`) + Copy Markdown/Link + keyboard shortcuts (`⌘/Ctrl+Enter` Run, `⌘/Ctrl+Shift+Enter` Prove & Run).
  - Dark (Graphite Workbench) & Light (Daylight Drafting) theme toggle.
  - Responsive read/explore view on mobile (stacked tabs: Lesson / Editor / Output).
  - Privacy-respecting analytics via owner's self-hosted Umami (`stats.mereith.com`, same non-PII pattern as ChipRank).
- **P1 — Fast Follow (Post-Launch)**:
  - Embedded `antt-lsp` WebSocket bridge for real-time hover types & goal inspection on `.antt` tabs (strictly per-session memory-capped).
  - Source-to-ASM line mapping highlights (Godbolt color-coded line correspondence).
  - Embeddable `<iframe>` widget mode (`?embed=1`) so bloggers and researchers can embed runnable Rattle proofs in their posts.
  - Diff view comparing checked vs bounds-free assembly side by side.

---

## 6. Art Direction Contract (Visual & Aesthetic Specification)

> This contract is the **single visual authority** for the implementing frontend Agent. Do not override tokens or introduce competing styles.

### 6.1 Five-Field Design Contract

1. **Primary Style & Rationale**: **Bespoke**
   - **Mode**: **Operate** (precision developer workbench, with a calm editorial reading lane for the 10-minute tour). Low expression budget: structural clarity, crisp typographic hierarchy, and zero visual noise outweigh ornamental flair.
   - **Visual Anchor**: **"Precision Proof Workbench — Zed/Linear Hairline Chrome × Logic-Analyzer Verdict Strip"**. Combines modern native editor structural restraint (1px hairlines, matte flat wells, keyboard-first affordances) with physical test-instrument telemetry (unambiguous stage readouts and proof-verdict locking).
   - **Color Strategy**: **Restrained** — 90% neutral slate-graphite (dark) or studio drafting gray-white (light) surfaces, ≤10% single burnished-copper brand accent, plus strictly separated semantic verdict tokens.
   - **Rejected Cliché & Rejected Opposite**: Explicitly rejects both the *neon-cyan-on-black AI devtool cliché* and the *warm-beige + editorial-serif + terracotta cliché*.

2. **Color Tokens**:
   ```css
   /* Default: Graphite Workbench (Dark) */
   :root[data-theme="dark"] {
     --canvas:  #111317;  /* App chrome & outer frame */
     --surface: #171A21;  /* Editor & pane well */
     --surface-elevated: #1E222B; /* Dropdowns, active tabs, hover */
     --ink:     #E6E9EF;  /* Primary text (contrast > 13:1) */
     --muted:   #8B93A5;  /* Secondary labels, line numbers (contrast > 5.2:1) */
     --line:    #262B36;  /* 1px structural hairlines */
     --accent:  #D97736;  /* Burnished copper: primary action & active indicator */
     --accent-ink: #0E1014; /* High-contrast ink on accent button (> 6.5:1) */

     /* Strictly semantic proof-verdict tokens (never decorative) */
     --verdict-proved:  #2EA06B;
     --verdict-failed:  #E05252;
     --verdict-warning: #D49B2A;
   }

   /* Alternate: Daylight Drafting (Light) */
   :root[data-theme="light"] {
     --canvas:  #F6F7F9;  /* Cool studio drafting paper (not warm beige) */
     --surface: #FFFFFF;  /* Editor & pane well */
     --surface-elevated: #ECEFF4;
     --ink:     #14171F;  /* Primary text (contrast > 14:1) */
     --muted:   #5A6275;  /* Secondary labels (contrast > 5.6:1) */
     --line:    #DFE3EB;  /* 1px structural hairlines */
     --accent:  #B85A1E;  /* Deep copper (contrast > 4.6:1 on white) */
     --accent-ink: #FFFFFF;

     --verdict-proved:  #1A7F4F;
     --verdict-failed:  #C53030;
     --verdict-warning: #9A6B0A;
   }
   ```

3. **Typography**:
   - **UI & Tour Sans**: `Geist`, fallback `-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif` — weights **`400`** (body) and **`600`** (headings/labels) only; 4-step workbench scale: `12px / 14px / 16px / 20px`; tour prose max-width `60ch`, line-height `1.65` (dark mode `+0.05`).
   - **Code, Proofs & Assembly Mono**: `JetBrains Mono` paired with `JuliaMono` / `DejaVu Sans Mono` fallback (mandatory so AnTT Unicode glyphs `≡ → × ⊎ ℕ ℤ ∗ ⊢ λ` render cleanly without tofu boxes or vertical jitter); `13.5px`–`14px`, line-height `1.6`.
   - **Tabular Numerals**: `font-variant-numeric: tabular-nums` enforced on all timings, memory stats, queue positions, line numbers, and assembly addresses.

4. **Tone & Copy Rules**:
   - English-first, sentence case headings, present tense, imperative action verbs (`Prove & Run`, `Reset lesson`, `Copy permalink`, `Inspect axioms`).
   - Concrete facts and numbers over marketing hype (`Verified down to x86-64 O3` instead of `Revolutionary next-gen AI safety`).
   - Error states always state *what failed* and *how to recover* (e.g., *"Proof queue full — try Fast Run (`--unproved`) or retry in 10 seconds"*).
   - Zero exclamation marks in UI chrome; zero emojis as icons or bullet markers (use crisp `16px` monochrome `lucide-react` stroke icons).

5. **Disallowed List (Hard Bans)**:
   - No purple/blue gradients, floating ambient glow orbs, neon borders, or glassmorphic backdrop blur used as decoration.
   - No marketing Hero section blocking access to the editor — the interactive workbench IS the homepage.
   - No nested rounded-shadow SaaS cards; divide panes and list items with crisp `1px solid var(--line)` hairlines only (shadows reserved strictly for popovers/modals/command palette).
   - No more than **one primary solid accent button** per toolbar (`Prove & Run`); all secondary actions (`Fast Run`, `Share`, `Reset`, `Theme`) use subtle ghost/outline styling.
   - No decorative emojis, fake social proof badges, or "Welcome to Rattle Playground" filler headings.
   - No browser-default ugly scrollbars, selection highlights, or focus rings — style all three with the palette tokens.

6. **Designed Motion Moment (Budget: Exactly One)**:
   - **Proof Pipeline Verdict Stepper**: While proving, a slim `2px` hairline progress indicator glides smoothly (`cubic-bezier(0.16, 1, 0.3, 1)`) across the stage chips (`Contracts → Typing → Theorem → Verdict`), snapping cleanly into a solid `PROVED · 0 AXIOMS` (or `PROOF FAILED`) verdict pill on completion. No generic staggered fade-ins on page load; all panes render immediately.

7. **Material Status**:
   - **Logo**: Custom minimal geometric SVG wordmark (simple monochrome hairline glyph + `rattle` in `Geist 600` + `playground` muted tag) — to be created by frontend agent cleanly; do NOT use Anthropic's logo.
   - **Brand colors**: Defined in §6.1(2).
   - **Fonts**: `Geist` + `JetBrains Mono` (self-hosted WOFF2 via Fontsource/Vite so zero external Google Fonts latency or privacy leak, plus subset `JuliaMono` WOFF2 for math glyphs).
   - **Screenshots / Demo content**: Real verified Rattle snippets from §4.

---

## 7. System Architecture & Infrastructure Design (`fb-us` + `mereith.dev`)

### 7.1 Verified `fb-us` Hardware & Capacity Budget (Inspected 2026-12-20)
| Resource | `fb-us` Total | Currently Available | Allocated to `rattle-play` VM |
|---|---|---|---|
| **CPU** | AMD Ryzen 7 5700G (8C / 16T @ 3.8GHz, **x86-64-v3, AVX2, SVM**) | Shared with `k8s-us`, `fry-crawler`, LXCs | **8 vCPU** (`host` CPU type so AVX2 passes through cleanly!) |
| **RAM** | 125 GiB | **50 GiB available** | **Bootstrap phase**: 32 GiB (one-time 4–6h build) <br> **Runtime steady state**: **20–24 GiB** |
| **Storage** | `pve/data` 790.38 GiB thin pool | **~460 GiB free** (41.5% used) | **80 GiB** thin-provisioned virtio-scsi disk (+ PVE clean snapshot) |
| **Public IP** | Single IP `38.58.179.254` | Shared by `k8s-us`, `step-ca`, `rustfs` | **Zero direct inbound ports needed** (served via Cloudflare Tunnel!) |
| **Network** | `vmbr1` (internal trusted) / **`vmbr2` (`10.66.0.0/24` isolated)** | `vmbr2` already configured | Dedicated isolated bridge (either `vmbr2` or new air-gapped bridge `vmbr3`) |

> **Critical Rattle Resource Finding (from `rattle/bazel/proofs.bzl`)**:
> Proving a crate peaks at: `contracts ~1.9 GB`, `typing ~1.1 GB`, `theorem ~4.4 GB`, `verdict ~5.0 GB`.
> Therefore, a **20–24 GiB VM** safely supports **2 concurrent Proof Workers (6 GiB cap each = 12 GiB)** + **4 concurrent Fast/AnTT Workers (1 GiB cap each = 4 GiB)** + Orchestrator/OS/page cache (~4–8 GiB) with zero swap thrashing!

### 7.2 High-Level Architecture

```mermaid
flowchart LR
    U["Browser (Global Users)"] -->|"HTTPS / SSE"| CF["Cloudflare Edge<br/>rattle.mereith.dev<br/>WAF + Rate Limit + Turnstile"]
    CF -->|"Cloudflare Tunnel<br/>(Outbound QUIC only)"| GW["Gateway / API Service<br/>(Axum Rust + Static SPA)<br/>Inside Isolated VM"]

    subgraph FBUS["fb-us Proxmox Host (Ryzen 7 5700G, AVX2)"]
        subgraph VM["Dedicated KVM VM: rattle-play (8 vCPU, 20-24G RAM, Ubuntu 24.04)<br/>On Isolated Bridge (NO vmbr1 / NO Host / NO Tailnet / Egress Locked)"]
            GW --> CACHE["SQLite WAL<br/>Content-Addressed Cache<br/>+ Share Snippets"]
            GW --> Q["Job Scheduler<br/>Fast Lane (4 slots)<br/>Proof Lane (2 slots)"]
            Q --> SB1["Ephemeral nsjail Sandbox<br/>(Fast: rattle --unproved / antt)"]
            Q --> SB2["Ephemeral nsjail Sandbox<br/>(Proof: pre-warmed stdlib + verdict)"]
            RO["Read-Only Immutable Artifacts<br/>/opt/rattle-ro/<br/>(rattle, antt, stdlib .rti/.rts/proofs)"] -.->|"ro bind"| SB1
            RO -.->|"ro bind"| SB2
        end
    end
```

### 7.3 Two-Lane Execution & Caching Strategy (Handling Traffic Spikes)
If the project hits Hacker News front page (e.g., 5,000–20,000 visitors/day):
1. **Layer 0 — Pre-warmed Content-Addressed Cache (Handles ~80–90% of HN clicks in <50ms)**:
   - Cache key: `SHA-256(rattle_rev || mode || dialect || sorted_files_content)`.
   - All 7 Tour lessons, all Gallery examples, AND the exact "Break It" challenge mutations are pre-computed into SQLite before launch.
   - Any user-submitted code that succeeds or fails is also cached (LRU eviction capped at 2 GB or 50,000 entries), so shared `/s/:id` links never re-run the prover unless edited!
2. **Layer 1 — Fast Lane (`4` concurrent workers, `<500ms` latency)**:
   - Runs `rattle build --unproved` against precompiled read-only O3 stdlib (`core, os, access, heap, global, alloc, std`) directly **without Bazel overhead**, OR standalone `antt check`.
   - Links into an ephemeral `tmpfs` binary, disassembles user symbols via `objdump`, and executes the binary inside a **second, even stricter execution-only sandbox** (no compiler files visible, strictly stdout/exit syscalls, 3s timeout).
3. **Layer 2 — Proof Lane (`2` concurrent workers, bounded queue depth `16`)**:
   - **Pre-warmed Direct Invocation vs Bazel**: During **M0**, the agent MUST verify whether invoking `rattle` subcommands (`contracts` / `typing` / `theorem` / `verdict`) directly against prebuilt read-only stdlib `.rti` / `.contracts` / `.theorem` files works cleanly without Bazel daemon overhead.
     - *Preferred path*: Direct `rattle` step pipeline (orchestrated by our Rust worker, copying zero stdlib files — read-only bind mount only!). Benefits: **100% deterministic per-job isolation, zero Bazel server state leakage, natural per-stage SSE progress events (`Contracts → Typing → Theorem → Verdict`), and ~2–5× lower memory overhead**.
     - *Fallback path*: Pre-warmed Bazel template repo with `--repository_cache` read-only + fresh `--output_user_root` on `tmpfs` per job (only if direct step invocation proves too brittle).
   - Queue overflow protection: If Proof Queue reaches 16 pending jobs, immediately return `HTTP 429` with clear recovery UI (*"Proof workers busy (16 queued) — switch to Fast Run or retry shortly"*).

---

## 8. Defense-in-Depth Security & Isolation Model

Because `anthropics/rattle` explicitly warns *"not security audited, should not be used for deployment or verification of untrusted or malicious code"*, security is a **first-class architectural pillar**, not an afterthought.

### 8.1 Threat Model
1. **Malicious Rattle/AnTT input exploiting compiler/prover bugs** (memory corruption in unaudited front end or AnTT Rust elaborator, exponential type-checking DoS, infinite proof loops).
2. **Malicious compiled binary execution** (user writes `unsafe` or `--unproved` code attempting syscalls, fork bombs, memory exhaustion, `/proc` inspection, or network exfiltration).
3. **Cache poisoning** (exploiting Rattle's documented *"stale AnTT cache"* vulnerability to trick another user's verification into accepting a false theorem).
4. **Build-system / FFI abuse** (injecting hostile `BUILD.bazel` rules, `include_bytes!("/etc/passwd")`, or `extern "C"` shellcode).
5. **Lateral movement or IP abuse on `fb-us`** (reaching `vmbr1`'s `k8s-us` / `step-ca` / `rustfs`, host PVE, tailnet, or using `38.58.179.254` for outbound spam/DDoS).

### 8.2 Five-Layer Defense Matrix

| Layer | Mechanism | Exact Enforcement Rules |
|---|---|---|
| **L1: Cloudflare Edge** | Cloudflare Proxy (`rattle.mereith.dev`) + WAF + Rate Limit + Turnstile | Max body `64 KiB`; per-IP rate limit (`20 Fast/min`, `6 Prove/min`); automatic Cloudflare Managed Challenge or Turnstile widget enabled for Proof Lane when queue depth > 8 or under attack. |
| **L2: Hardware VM Isolation (`fb-us` PVE)** | Dedicated KVM VM (`rattle-play`) on isolated bridge (`vmbr2` `10.66.0.x`) | Zero access to `vmbr1` (`100.100.3.0/24`), host PVE, or tailnet (`100.64.0.0/10`, RFC1918 dropped in `FORWARD`/`INPUT`). **Strict Runtime Egress Firewall**: after one-time setup/bootstrap, host `iptables` locks the VM's outbound traffic to **Cloudflare Tunnel endpoints ONLY** (or `DROP` all outbound from sandbox UIDs + host rate-limit) so a compromised VM cannot scan/DDoS from `.254`. Zero inbound public ports exposed on `.254`. |
| **L3: Per-Job Ephemeral Sandbox (`nsjail`)** | Fresh Linux namespaces + read-only immutable root + ephemeral `tmpfs` per job | Every compile/prove/run spawns an isolated `nsjail` instance (`--unshare_all`, empty network namespace `--clone_newnet`, UID/GID mapped to unprivileged `65534:65534`, read-only bind of `/opt/rattle-ro`, writable `tmpfs` workspace capped at `128 MiB` destroyed immediately on exit). **Zero persistent cache shared across jobs** → completely neutralizes Rattle's stale AnTT cache vulnerability! |
| **L4: Kernel, Seccomp & Resource Guardrails** | cgroup v2 + seccomp-bpf + hard timeouts + 2-stage compile/run split | **Compile/Prove sandbox**: `cpu.max` (4 cores), `memory.max` (`6 GiB` Proof / `1 GiB` Fast), `pids.max=64`, wall timeout `45s` (Proof) / `10s` (Fast), `rlimit_fsize=64 MiB`. <br> **Binary Run sandbox** (separate invocation!): `memory.max=128 MiB`, `pids.max=8`, wall timeout `3s`, `stdout+stderr` cap `64 KiB`, strict seccomp allowlist (only basic memory/write/exit/clock syscalls needed by zero-libc Rattle binaries — `socket`, `execve` after entry, `ptrace`, `mount`, `openat` outside `/dev/null` blocked!). |
| **L5: Input & Build Surface Lockdown** | Strict file whitelist + static pre-check | Users can **only** submit UTF-8 text for `src/main.rt`, `specs/Lib.antt`, `proofs/Lib.antt` (max `32 KiB` total). Server generates fixed safe build config. Reject `extern "C"`, `#[link]`, `include_bytes!`, `include_str!`, `--allow-holes`, and `--allow-native-ext` at API boundary before touching sandbox. |

### 8.3 Operational Recovery & Observability
- Take an immutable **PVE snapshot (`clean-bootstrapped`)** immediately after M0 toolchain bootstrap succeeds — if anything ever looks anomalous, revert VM to clean state in <30 seconds.
- Export lightweight Prometheus metrics (`/metrics` bound to internal management interface only) or push daily health/abuse alerts to owner's `ntfy.mereith.com`.
- Automated systemd watchdog inside VM cleans stale `/tmp` / cgroup remnants every 5 minutes.

---

## 9. API Contract & Data Schema

### 9.1 HTTP & SSE Endpoints (`/api/v1`)
- `GET /api/v1/lessons` — Returns structured list of 7 interactive tour lessons + gallery examples (metadata, markdown prompt, "Break It" challenge, initial files).
- `POST /api/v1/execute`
  - Request:
    ```json
    {
      "mode": "prove_and_run" | "fast_run" | "antt_check",
      "dialect": "rattle" | "rust",
      "files": {
        "src/main.rt": "...",
        "specs/Lib.antt": "...",
        "proofs/Lib.antt": "..."
      },
      "include_asm": true,
      "turnstile_token": "optional"
    }
    ```
  - Response (cache hit): `200 OK` with full `ExecutionResult` + `"cached": true`.
  - Response (cache miss): `202 Accepted` with `{ "job_id": "ulid", "queue_position": 1, "stream_url": "/api/v1/jobs/<id>/stream" }`.
- `GET /api/v1/jobs/:id/stream` — Server-Sent Events (`text/event-stream`):
  - `event: stage` → `{ "stage": "queued" | "contracts" | "typing" | "theorem" | "verdict" | "compiling" | "running", "elapsed_ms": 1420 }`
  - `event: complete` → full `ExecutionResult`:
    ```json
    {
      "status": "proved" | "proof_failed" | "compile_error" | "runtime_error" | "timeout" | "unproved_ok",
      "cached": false,
      "verdict": {
        "proved": true,
        "axioms": [],
        "unconfined": false,
        "stages_ms": { "contracts": 1200, "typing": 650, "theorem": 3100, "verdict": 1800, "run": 12 }
      },
      "stdout": "max(3, 7) = 7\n",
      "stderr": "",
      "exit_code": 0,
      "diagnostics": [
        { "file": "src/main.rt", "line": 4, "col": 12, "severity": "error", "message": "..." }
      ],
      "assembly": "main:\n  mov eax, edi\n  ...",
      "rattle_commit": "3237c14"
    }
    ```
- `POST /api/v1/share` → Validates size/UTF-8, stores deduplicated snippet, returns `{ "id": "k7x9p2", "url": "https://rattle.mereith.dev/s/k7x9p2" }`.
- `GET /api/v1/share/:id` → Returns saved files, mode, dialect, and cached result if available.
- `GET /api/v1/health` → `{ "ok": true, "rattle_commit": "3237c14", "fast_busy": 0, "proof_busy": 0, "proof_queue": 0 }`.

### 9.2 SQLite Schema (WAL Mode)
```sql
CREATE TABLE cache_entries (
  hash         TEXT PRIMARY KEY,       -- SHA-256 of (rev, mode, dialect, files)
  mode         TEXT NOT NULL,
  result_json  TEXT NOT NULL,          -- Compressed/plain ExecutionResult JSON
  created_at   INTEGER NOT NULL,
  last_hit_at  INTEGER NOT NULL,
  hit_count    INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE snippets (
  id           TEXT PRIMARY KEY,       -- 7-char base62 slug
  content_hash TEXT NOT NULL UNIQUE,   -- Deduplicate identical shares
  mode         TEXT NOT NULL,
  dialect      TEXT NOT NULL,
  files_json   TEXT NOT NULL,
  title        TEXT,
  created_at   INTEGER NOT NULL,
  views        INTEGER NOT NULL DEFAULT 0
);
```

---

## 10. Implementation Tech Stack & Repo Structure

Standalone public/private GitHub repository: `Mereithhh/rattle-playground` (recommended stack optimized for low latency, single-binary backend, and fast agent iteration):

- **Frontend (`/web`)**: React 19 + TypeScript + Vite + Tailwind CSS v4 (strictly bound to §6 CSS tokens) + `@monaco-editor/react` (custom Monarch grammar + Unicode math snippet provider) + `lucide-react` + `react-resizable-panels`. Built static bundle embedded or served directly by Axum (or Cloudflare Pages for zero-origin static load).
- **Backend (`/server`)**: Rust + **Axum** + `tokio` + `sqlx` (SQLite) + `tower-http`. Spawns `nsjail` sandboxes via `tokio::process::Command` with bounded semaphores (`fast_sem=4`, `proof_sem=2`).
- **Sandbox & Provisioning (`/infra`)**:
  - `bootstrap-rattle.sh`: Reproducible script to build `antt` + bootstrap `rattle` + export immutable `/opt/rattle-ro/` bundle (compiler binary, `antt` binary, precompiled stdlib `.rti`/`.rts`/`.contracts`/`.theorem` artifacts).
  - `nsjail-compile.cfg`, `nsjail-prove.cfg`, `nsjail-run.cfg`: Versioned `nsjail` + seccomp configs.
  - `prewarm-cache.py`: Runs all 7 lessons + gallery examples + "Break It" variants against the local API to populate SQLite cache before launch.
  - `security-test.py`: Automated adversarial test suite (fork bomb, OOM allocation, infinite loop, `/etc/passwd` read, outbound TCP/DNS attempt, stale cache probe, `extern "C"` injection, oversized payload).

---

## 11. Phased Execution Roadmap (For Agent Handoff)

| Phase | Goal | Key Deliverables & Exit Criteria | Est. Effort |
|---|---|---|---|
| **M0: Toolchain & VM Provisioning** | Provision isolated KVM VM `rattle-play` on `fb-us` (`vmbr2`), bootstrap Rattle, benchmark real prove latency, snapshot clean VM. | 1. VM up (32G temp RAM → 20–24G after build, 8 vCPU `host`, 80G disk). <br> 2. `rattle` & `antt` built from commit `3237c14`, stdlib precompiled into `/opt/rattle-ro/`. <br> 3. **Spike verified**: confirm direct `rattle` proof invocation without Bazel (or fallback Bazel template) + measure exact cold prove latency & peak RSS. <br> 4. PVE snapshot `clean-bootstrapped` saved. | 4–6h unattended build + ~2h setup |
| **M1: Sandboxed Execution Engine & API** | Build Rust/Axum backend + `nsjail` two-lane sandboxes + SQLite cache + SSE streaming + security suite. | 1. All 3 modes (`prove_and_run`, `fast_run`, `antt_check`) working end-to-end inside `nsjail`. <br> 2. `verdict.axioms` parser + `objdump` x86-64 O3 assembly extractor. <br> 3. **100% pass on `security-test.py`** (fork bomb, OOM, network egress, FS escape, FFI rejection). | ~1 day (agent-assisted) |
| **M2: Workbench UI & 7-Lesson Tour** | Build the full web UI strictly adhering to §6 Art Direction Contract + write & verify all 7 lessons + examples. | 1. Custom `.rt` + `.antt` syntax highlighting & LaTeX Unicode input. <br> 2. Both Dark & Light themes verified (Playwright desktop + mobile screenshots, contrast ≥ 4.5:1, zero overflow). <br> 3. All 7 lessons & "Break It" variants verified against real backend and pre-cached. | ~1–2 days (agent-assisted) |
| **M3: Hardening & Deployment** | Wire `rattle.mereith.dev` via Cloudflare Tunnel + WAF/rate-limits + VM egress lock + load test. | 1. `cloudflared` tunnel live on `https://rattle.mereith.dev`. <br> 2. Host firewall verifies VM cannot ping `100.100.3.1`, `100.100.3.20`, `1.1.1.1` (except CF tunnel), or host. <br> 3. Load test: 50 concurrent cached requests (<100ms p95) + 10 concurrent custom proofs (clean queue + recovery). | ~0.5 day |
| **M4: Public Launch & Distribution** | Launch to overseas developer communities while Rattle momentum is hot. | See §12 Launch Playbook. | ~2 hours |

---

## 12. Overseas Launch & Promotion Playbook

Timing matters: `anthropics/rattle` is peaking right now (19.4k stars in 48h). Shipping within **3–5 days** maximizes organic reach.

- **Positioning Hook (HN / Lobsters / Reddit)**:
  - Title idea: *"Show HN: Rattle Playground – Try Anthropic's verified Rust-like language in the browser (with a 10-min tour)"*
  - Core angle that engineers love: Explain *why* you built it (4–6h Linux+AVX2 bootstrap wall), invite people to **break a contract in Lesson 2/3 and inspect the zero-bounds-check x86-64 assembly**, and briefly share the **multi-layer isolation design** (HN loves pragmatic security engineering notes!).
- **Distribution Channels**:
  1. **Hacker News (`Show HN`)** — highest leverage for PL/systems crowd; attach a short engineering comment on the `nsjail` + KVM sandbox & two-lane cache.
  2. **X / Twitter** — 30-second crisp screen recording showing editing one line of `requires`, watching `PROVED` flip to `PROOF FAILED`, and inspecting O3 assembly.
  3. **Reddit** — `r/rust`, `r/ProgrammingLanguages`, `r/FormalMethods`.
  4. **GitHub** — Comment factually on [`anthropics/rattle#194`](https://github.com/anthropics/rattle/issues/194) (community awesome list) and [`anthropics/rattle#214`](https://github.com/anthropics/rattle/issues/214) (ecosystem notes, stating exact sandbox/proof boundaries clearly).
  5. **Lobste.rs** — PL/verification community loves concise technical writeups.

---

## 13. Open Decisions for Owner Confirmation

Before kicking off **M0** and handing this spec to a coding Agent, please confirm:

1. **Domain**: Confirm **`https://rattle.mereith.dev`** (assuming `meredith.dev` was voice-to-text for `mereith.dev`).
2. **Repo Visibility**: Should `Mereithhh/rattle-playground` be **public open-source (Apache 2.0)** (great for HN trust & security review!) or private first?
3. **Bootstrap Start**: Ready to spin up the isolated KVM VM on `fb-us` (temporarily 32 GiB RAM for the 4–6h Rattle bootstrap, then 20–24 GiB steady state) right now so the toolchain finishes building overnight?

---

## 14. Visual Canvas & Playable Verified Mini-Games Protocol

To make Rattle immediately tangible and fun for curious visitors as well as formal-methods engineers, the playground supports structured stdout markers rendered directly in the **`Visual / Play`** tab alongside normal terminal output.

### 14.1 Structured Output Protocols
- **`@FRAME <width> <height> <row0>|<row1>|...`**: Grid-based animation frames (used by **Rattle Jump** mini-platformer and **Conway's Game of Life**).
  - For `rattle-jump`, each line is prefixed with `@FRAME 24 12 ` (or followed by optional HUD metadata `score=3 coins=2 tick=14 status=PLAY|WIN|OVER`).
  - Tile legend (Rattle Jump): `.` empty sky, `#` copper brick platform, `=` ground, `P` player, `o` coin, `^` spike, `F` goal flag, `E` patrol hazard.
  - Tile legend (Game of Life): `.` dead cell, `#` live cell.
- **`@PPM <width> <height>`**: Followed by P3 ASCII RGB triplets (used by **Verified Ray Tracer**). The backend extracts these into a structured `visual: { kind: "ppm", width, height, pixels: [...] }` or raw P3 string decoded directly onto an HTML5 `<canvas>`.
- **`@TELEMETRY <tick> <alt> <vel> <fuel> <thrust> [status]`**: Per-tick physics telemetry (used by **Lunar Lander**), rendered as a live animated descent viewport with gauges.

### 14.2 Interactive Live Play WebSocket (`/api/v1/play/:id`)
1. When a playable demo (e.g. `rattle-jump`) compiles and runs via `POST /api/v1/execute`, the backend temporarily keeps the compiled binary under `/tmp/rattle-bins/<job_id>` (10-minute TTL, auto-cleaned).
2. Clicking **Play Live** opens a WebSocket to `/api/v1/play/:id`.
3. The backend spawns the compiled binary inside the strict run-only sandbox (`64 MiB` RAM, `pids.max=8`, zero network, `60s` max wall time, `15s` idle timeout), sends `INTERACTIVE\n` on stdin, forwards single-character commands (`L`, `R`, `J`, `U`, `D`, `N`, `Q`), and streams `@FRAME` lines back to the browser canvas.
4. Even if no live WS is open (or on cached static playback), the default run outputs a deterministic victory replay sequence so **one click immediately animates**.
