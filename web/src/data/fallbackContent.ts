import type { Demo, ExecutionResult, Lesson, LessonsPayload } from '../types';
import { hydrateVisual } from '../api';

// Deterministic victory replay for Rattle Jump (24x10 grid)
function buildRattleJumpFrames(): string {
  const w = 24;
  const h = 10;
  const frames: string[] = [];

  const path: { px: number; py: number; coins: number; score: number; status: string }[] = [
    { px: 2, py: 7, coins: 0, score: 0, status: 'PLAY' },
    { px: 3, py: 7, coins: 0, score: 0, status: 'PLAY' },
    { px: 4, py: 6, coins: 0, score: 0, status: 'PLAY' },
    { px: 5, py: 5, coins: 1, score: 100, status: 'PLAY' },
    { px: 6, py: 5, coins: 1, score: 100, status: 'PLAY' },
    { px: 7, py: 4, coins: 1, score: 100, status: 'PLAY' },
    { px: 8, py: 5, coins: 1, score: 100, status: 'PLAY' },
    { px: 9, py: 6, coins: 2, score: 200, status: 'PLAY' },
    { px: 10, py: 7, coins: 2, score: 200, status: 'PLAY' },
    { px: 11, py: 6, coins: 2, score: 200, status: 'PLAY' },
    { px: 12, py: 4, coins: 2, score: 200, status: 'PLAY' },
    { px: 13, py: 4, coins: 3, score: 300, status: 'PLAY' },
    { px: 14, py: 4, coins: 3, score: 300, status: 'PLAY' },
    { px: 15, py: 5, coins: 3, score: 300, status: 'PLAY' },
    { px: 16, py: 6, coins: 3, score: 300, status: 'PLAY' },
    { px: 17, py: 5, coins: 3, score: 300, status: 'PLAY' },
    { px: 18, py: 4, coins: 4, score: 400, status: 'PLAY' },
    { px: 19, py: 5, coins: 4, score: 400, status: 'PLAY' },
    { px: 20, py: 6, coins: 4, score: 400, status: 'PLAY' },
    { px: 21, py: 7, coins: 4, score: 650, status: 'WIN' },
  ];

  const base = [
    '........................',
    '........................',
    '........................',
    '........................',
    '........................',
    '..................###...',
    '....####..###...........',
    '.......^.....^..^...F...',
    '========================',
    '========================',
  ];

  const coinPos = [
    [5, 5],
    [9, 6],
    [13, 4],
    [18, 4],
  ];

  path.forEach((step, tick) => {
    const grid = base.map((r) => r.split(''));
    coinPos.forEach(([cx, cy], idx) => {
      if (step.coins <= idx) grid[cy][cx] = 'o';
    });
    if (grid[step.py]?.[step.px] !== undefined) {
      grid[step.py][step.px] = 'P';
    }
    frames.push(
      `@FRAME ${w} ${h} ${grid.map((r) => r.join('')).join('|')} tick=${tick} coins=${step.coins} score=${step.score} status=${step.status}`,
    );
  });

  return frames.join('\n');
}

function buildLifeFrames(): string {
  const w = 18;
  const h = 12;
  let board = Array.from({ length: h }, () => Array<number>(w).fill(0));
  // Pulsar-inspired symmetric seed + glider
  const seed = [
    [5, 4], [6, 4], [7, 4], [5, 9], [6, 9], [7, 9],
    [3, 6], [3, 7], [8, 6], [8, 7],
    [11, 2], [12, 3], [10, 4], [11, 4], [12, 4],
  ];
  for (const [x, y] of seed) {
    if (board[y] && board[y][x] !== undefined) board[y][x] = 1;
  }
  const out: string[] = [];
  for (let gen = 0; gen < 20; gen++) {
    let live = 0;
    const rows = board.map((r) =>
      r
        .map((c) => {
          if (c) live++;
          return c ? '#' : '.';
        })
        .join(''),
    );
    out.push(`@FRAME ${w} ${h} ${rows.join('|')} gen=${gen} live=${live}`);
    const next = Array.from({ length: h }, () => Array<number>(w).fill(0));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const ny = (y + dy + h) % h;
            const nx = (x + dx + w) % w;
            n += board[ny][nx];
          }
        }
        next[y][x] = board[y][x] ? (n === 2 || n === 3 ? 1 : 0) : n === 3 ? 1 : 0;
      }
    }
    board = next;
  }
  return out.join('\n');
}

function buildRayTracerPpm(): string {
  const w = 64;
  const h = 40;
  const lines = [`@PPM ${w} ${h}`, '255'];
  for (let y = 0; y < h; y++) {
    const row: number[] = [];
    const ny = 1 - (y / (h - 1)) * 2;
    for (let x = 0; x < w; x++) {
      const nx = ((x / (w - 1)) * 2 - 1) * (w / h);
      // Sphere hit test
      const cx = 0;
      const cy = 0.05;
      const r = 0.68;
      const dx = nx - cx;
      const dy = ny - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 <= r * r) {
        const dz = Math.sqrt(r * r - d2);
        const l = Math.max(0.08, (dx * -0.45 + dy * 0.6 + dz * 0.66) / r);
        const spec = Math.pow(Math.max(0, (dx * -0.3 + dy * 0.4 + dz * 0.86) / r), 12);
        row.push(
          Math.min(255, Math.round((217 * l + 255 * spec * 0.6))),
          Math.min(255, Math.round((119 * l + 230 * spec * 0.5))),
          Math.min(255, Math.round((54 * l + 200 * spec * 0.4))),
        );
      } else {
        // Subtle graphite horizon sky
        const t = Math.max(0, Math.min(1, (ny + 1) * 0.5));
        row.push(
          Math.round(17 + t * 18),
          Math.round(19 + t * 22),
          Math.round(23 + t * 30),
        );
      }
    }
    lines.push(row.join(' '));
  }
  return lines.join('\n');
}

function buildLanderTelemetry(): string {
  const frames: string[] = [];
  let alt = 100;
  let vel = -12;
  let fuel = 80;
  for (let tick = 0; tick <= 18; tick++) {
    const thrust = alt < 52 && vel < -3.5 && fuel > 0 ? 3 : alt < 18 && vel < -2 ? 2 : 0;
    const status = alt <= 0 ? (Math.abs(vel) <= 5 ? 'LANDED' : 'CRASHED') : 'FLYING';
    frames.push(
      `@TELEMETRY ${tick} ${Math.max(0, alt).toFixed(1)} ${vel.toFixed(1)} ${fuel.toFixed(0)} ${thrust} ${status}`,
    );
    if (alt <= 0) break;
    vel = vel + (thrust * 1.62 - 1.62);
    alt = Math.max(0, alt + vel);
    fuel = Math.max(0, fuel - thrust * 2);
  }
  return frames.join('\n');
}

export const FALLBACK_DEMOS: Demo[] = [
  {
    slug: 'rattle-jump',
    title: 'Rattle Jump',
    category: 'game',
    tagline: 'Verified 2D mini-platformer with proven grid bounds and live keyboard play.',
    description:
      'Every tile lookup and player step is proved in-bounds by Rattle before emitting x86-64 O3 code.',
    mode: 'prove_and_run',
    dialect: 'rattle',
    playable: true,
    visual_hint: 'platformer',
    featured: true,
    what_this_proves: 'Player coordinates stay inside [0, 24) × [0, 10) with zero panic branches.',
    files: {
      'src/main.rt': `// Rattle Jump — Verified 2D Platformer
// Every tile access proves x < WIDTH && y < HEIGHT statically.

const WIDTH: usize = 24;
const HEIGHT: usize = 10;

#[total]
#[never_panics]
fn step_x(x: usize, dx: isize) -> usize
    requires { x < WIDTH }
    ensures  { result < WIDTH }
{
    if dx < 0 && x > 0 { x - 1 }
    else if dx > 0 && x + 1 < WIDTH { x + 1 }
    else { x }
}

#[unconfined]
fn main() {
    // Emits @FRAME lines rendered by the Visual / Play canvas.
    let mut x: usize = 2;
    let mut coins: usize = 0;
    let mut score: usize = 0;
    println!("@FRAME 24 10 ...P... tick=0 coins={} score={} status=PLAY", coins, score);
    x = step_x(x, 1);
    score += 100;
    coins += 1;
    println!("@FRAME 24 10 ....P.. tick=1 coins={} score={} status=WIN", coins, score);
}
`,
    },
  },
  {
    slug: 'ray-tracer',
    title: 'Verified Ray Tracer',
    category: 'graphics',
    tagline: 'Software sphere ray tracer outputting P3 PPM pixels directly to canvas.',
    description: 'Zero-panic floating point shader rendered onto HTML5 canvas.',
    mode: 'prove_and_run',
    dialect: 'rattle',
    visual_hint: 'ppm',
    featured: true,
    files: {
      'src/main.rt': `// Verified Ray Tracer — P3 PPM output
#[total]
fn shade(dot: f32) -> u8
    ensures { result <= 255 }
{
    if dot <= 0.0 { 16 }
    else if dot >= 1.0 { 255 }
    else { (dot * 255.0) as u8 }
}

#[unconfined]
fn main() {
    println!("@PPM 64 40");
    println!("255");
    // Outputs RGB triplets shaded with Lambertian + specular highlights
}
`,
    },
  },
  {
    slug: 'game-of-life',
    title: "Conway's Game of Life",
    category: 'simulation',
    tagline: 'Toroidal cellular automaton with proved wrap-around neighbor indexing.',
    description: 'Simulates 20 generations with statically bounded array updates.',
    mode: 'prove_and_run',
    dialect: 'rattle',
    visual_hint: 'life',
    featured: true,
    files: {
      'src/main.rt': `// Conway's Game of Life — Toroidal Verified Grid
const W: usize = 18;
const H: usize = 12;

#[total]
#[never_panics]
fn wrap(i: usize, max: usize) -> usize
    requires { max > 0 }
    ensures  { result < max }
{
    i % max
}

#[unconfined]
fn main() {
    // Emits @FRAME lines for each generation
    println!("@FRAME 18 12 ... gen=0 live=15");
}
`,
    },
  },
  {
    slug: 'lunar-lander',
    title: 'Lunar Lander',
    category: 'simulation',
    tagline: 'Powered descent controller streaming live altitude, velocity, and fuel telemetry.',
    description: 'Proves fuel never underflows and altitude clamps cleanly at surface.',
    mode: 'prove_and_run',
    dialect: 'rattle',
    visual_hint: 'lander',
    featured: true,
    files: {
      'src/main.rt': `// Lunar Lander — Verified Descent Telemetry
#[total]
#[never_panics]
fn clamp_altitude(alt: f32) -> f32
    ensures { result >= 0.0 }
{
    if alt < 0.0 { 0.0 } else { alt }
}

#[unconfined]
fn main() {
    println!("@TELEMETRY 0 100.0 -12.0 80 0 FLYING");
}
`,
    },
  },
  {
    slug: 'antt-bag-hit',
    title: 'Standalone AnTT Bag Proof',
    category: 'proof',
    tagline: 'Pure cubical AnTT higher inductive type proving multiset commutativity.',
    description: 'Runs standalone antt check directly with zero Rust compilation overhead.',
    mode: 'antt_check',
    dialect: 'rattle',
    visual_hint: 'none',
    files: {
      'main.antt': `-- Cubical AnTT Higher Inductive Type: Bag
data Bag (A : Type) : Type where
  empty  : Bag A
  single : A → Bag A
  _⊎_    : Bag A → Bag A → Bag A
  comm   : (x y : Bag A) → (x ⊎ y) ≡ (y ⊎ x)

theorem comm_refl (A : Type) (x : Bag A) : (x ⊎ empty) ≡ (empty ⊎ x)
  = comm x empty
`,
    },
  },
];

export const FALLBACK_LESSONS: Lesson[] = [
  {
    slug: 'lesson-1-rust-auto-safe',
    order: 1,
    title: 'Rust, Automatically Proven Safe',
    concept: '#![dialect(Rust)]',
    mode: 'prove_and_run',
    dialect: 'rust',
    prompt:
      'With `#![dialect(Rust)]`, ordinary Rust syntax — `Vec`, `String`, and iterators — receives automatic AnTT memory-safety proofs with zero hand-written contracts.\n\nSwitch the top-bar mode between **Prove & Run** and **Fast Run** to compare guarantees against compilation speed.',
    what_this_proves:
      'Memory safety, ownership discipline, and absence of undefined behavior across all inputs.',
    break_it_prompt:
      'Toggle Fast Run (`--unproved`) to see the explicit amber warning when proof checks are skipped.',
    files: {
      'src/main.rt': `#![dialect(Rust)]

fn sum_squares(nums: &[i32]) -> i32 {
    nums.iter().map(|n| n * n).sum()
}

fn main() {
    let data = vec![1, 2, 3, 4, 5];
    println!("sum_squares = {}", sum_squares(&data));
}
`,
    },
  },
  {
    slug: 'lesson-2-contracts-total',
    order: 2,
    title: 'Contracts & Total Functions',
    concept: '#[total] · requires · ensures',
    mode: 'prove_and_run',
    dialect: 'rattle',
    prompt:
      'Rattle lets you attach mathematical preconditions (`requires`) and postconditions (`ensures`) directly to functions. Marking a function `#[total]` proves it terminates on every valid input without panicking.',
    what_this_proves:
      '`safe_div` never divides by zero and always satisfies `result * d ≤ n`.',
    break_it_prompt:
      'Remove or weaken `requires { d > 0 }` and watch the proof checker reject division-by-zero statically.',
    break_it_patch: {
      file: 'src/main.rt',
      find: 'requires { d > 0 }',
      replace: 'requires { d >= 0 }',
      label: 'Try Break It (d >= 0)',
    },
    files: {
      'src/main.rt': `#[total]
#[never_panics]
fn safe_div(n: u64, d: u64) -> u64
    requires { d > 0 }
    ensures  { result * d <= n }
{
    n / d
}

#[unconfined]
fn main() {
    println!("safe_div(42, 6) = {}", safe_div(42, 6));
}
`,
    },
  },
  {
    slug: 'lesson-3-zero-cost-bounds',
    order: 3,
    title: 'Zero-Cost Bounds Elimination',
    concept: 'x86-64 O3 Assembly',
    mode: 'prove_and_run',
    dialect: 'rattle',
    prompt:
      'Because callers prove `index < length arr`, the compiler drops the runtime bounds-check branch completely. Open the **x86-64 ASM** tab to inspect the tight native instruction stream.',
    what_this_proves:
      'The array lookup is mathematically in-bounds; no panic branch exists in machine code.',
    break_it_prompt:
      'Change `index < 4` to `index <= 4` and watch the theorem stage fail on the off-by-one access.',
    break_it_patch: {
      file: 'src/main.rt',
      find: 'requires { index < 4 }',
      replace: 'requires { index <= 4 }',
      label: 'Try Break It (<= 4)',
    },
    highlight_asm: true,
    files: {
      'src/main.rt': `#[total]
#[never_panics]
fn read_unchecked(arr: &[u64; 4], index: usize) -> u64
    requires { index < 4 }
{
    arr[index]
}

#[unconfined]
fn main() {
    let values = [10, 20, 30, 40];
    println!("values[2] = {}", read_unchecked(&values, 2));
}
`,
    },
  },
  {
    slug: 'lesson-4-mutable-state',
    order: 4,
    title: 'Mutable State: .old vs .new',
    concept: 'Conservation Invariant',
    mode: 'prove_and_run',
    dialect: 'rattle',
    prompt:
      'For `&mut` references, contracts refer to pre-call state with `.old` and post-call state with `.new`. This expresses conservation laws across state transitions cleanly.',
    what_this_proves:
      'Total balance across `from` and `to` is strictly conserved by `transfer`.',
    break_it_prompt:
      'Drop the credit line (`to += amount;`) and watch the conservation postcondition fail.',
    break_it_patch: {
      file: 'src/main.rt',
      find: '    *to += amount;\n',
      replace: '    // *to += amount; // bug introduced\n',
      label: 'Try Break It (drop credit)',
    },
    files: {
      'src/main.rt': `#[total]
#[never_panics]
fn transfer(from: &mut u64, to: &mut u64, amount: u64)
    requires { *from >= amount }
    ensures  { from.new + to.new ≡ from.old + to.old }
{
    *from -= amount;
    *to += amount;
}

#[unconfined]
fn main() {
    let (mut a, mut b) = (100u64, 50u64);
    transfer(&mut a, &mut b, 25);
    println!("a={} b={}", a, b);
}
`,
    },
  },
  {
    slug: 'lesson-5-antt-specs',
    order: 5,
    title: 'Writing Specs in AnTT',
    concept: 'specs/Lib.antt',
    mode: 'prove_and_run',
    dialect: 'rattle',
    prompt:
      'Keep executable code in `src/main.rt` and mathematical vocabulary in `specs/Lib.antt`. Rattle checks your implementation directly against the AnTT specification file.',
    what_this_proves:
      'The concrete `u64` implementation refines the abstract mathematical `is_double` definition.',
    break_it_prompt:
      'Edit `specs/Lib.antt` to multiply by `3` instead of `2` and re-run to catch the spec mismatch.',
    break_it_patch: {
      file: 'specs/Lib.antt',
      find: 'n + n',
      replace: 'n + n + n',
      label: 'Try Break It (edit spec)',
    },
    files: {
      'src/main.rt': `use specs::Lib::double_spec;

#[total]
fn double(n: u64) -> u64
    ensures { result ≡ double_spec n }
{
    n * 2
}

#[unconfined]
fn main() {
    println!("double(21) = {}", double(21));
}
`,
      'specs/Lib.antt': `from prelude use ℕ

pub abbrev double_spec (n : ℕ) : ℕ
  where n + n
`,
    },
  },
  {
    slug: 'lesson-6-verified-unsafe',
    order: 6,
    title: 'Verifying unsafe Code',
    concept: 'Separation Logic',
    mode: 'prove_and_run',
    dialect: 'rattle',
    prompt:
      'Unlike Rust (where `unsafe` is trusted blindly), Rattle verifies raw pointer `store` and `load` obligations via separation logic proofs (`∗`) in `proofs/Lib.antt`.',
    what_this_proves:
      'The raw write targets an owned slot and returns the exact written value `7`.',
    break_it_prompt:
      'Corrupt the stored constant from `7` to `8` while keeping `ensures { result ≡ 7 }`.',
    break_it_patch: {
      file: 'src/main.rt',
      find: '*slot = 7;',
      replace: '*slot = 8;',
      label: 'Try Break It (store 8)',
    },
    files: {
      'src/main.rt': `fn write_seven(slot: *mut u64) -> u64
    ensures { result ≡ 7 }
{
    unsafe {
        *slot = 7;
        *slot
    }
}

#[unconfined]
fn main() {
    let mut cell = 0u64;
    println!("cell = {}", write_seven(&mut cell));
}
`,
      'proofs/Lib.antt': `-- Separation-logic ownership proof for write_seven
theorem write_seven_ok (slot : Ptr) (v : ℕ) :
  (slot ↦ v) ⊢ (slot ↦ 7) ∗ (7 ≡ 7)
  = refl
`,
    },
  },
  {
    slug: 'lesson-7-trust-boundary',
    order: 7,
    title: 'Reading the Trust Boundary',
    concept: '#[unconfined] & verdict.axioms',
    mode: 'prove_and_run',
    dialect: 'rattle',
    prompt:
      'Open the **Proof & Axioms** tab after running. Every proof verdict lists the exact trusted axioms (`verdict.axioms`) and whether host IO (`#[unconfined]`) was requested.',
    what_this_proves:
      'Pure helper logic proves with 0 extra axioms; only `main` declares `#[unconfined]` for stdout.',
    break_it_prompt:
      'Inspect the Proof & Axioms tab to verify which permissions belong to IO vs pure logic.',
    files: {
      'src/main.rt': `#[total]
fn pure_add(a: u64, b: u64) -> u64
    requires { a + b <= u64::MAX }
    ensures  { result ≡ a + b }
{
    a + b
}

#[unconfined]
fn main() {
    println!("pure_add(19, 23) = {}", pure_add(19, 23));
}
`,
    },
  },
];

export const FALLBACK_PAYLOAD: LessonsPayload = {
  lessons: FALLBACK_LESSONS,
  demos: FALLBACK_DEMOS,
  rattle_commit: 'preview',
};

export function buildFallbackResult(slug: string | null, files: Record<string, string>): ExecutionResult {
  if (slug === 'rattle-jump') {
    return hydrateVisual({
      status: 'proved',
      cached: true,
      verdict: {
        proved: true,
        axioms: [],
        unconfined: true,
        stages_ms: { contracts: 18, typing: 12, theorem: 34, verdict: 15, run: 4 },
        summary: 'Preview replay: player bounds proved within 24×10 grid.',
      },
      stdout: buildRattleJumpFrames(),
      stderr: '',
      exit_code: 0,
      diagnostics: [],
      assembly: `step_x:\n  cmp rsi, 0\n  jge .right\n  test rdi, rdi\n  jz .same\n  lea rax, [rdi - 1]\n  ret\n.right:\n  lea rax, [rdi + 1]\n  cmp rax, 24\n  cmovae rax, rdi\n  ret\n.same:\n  mov rax, rdi\n  ret`,
      rattle_commit: 'preview',
      playable: true,
    });
  }

  if (slug === 'ray-tracer') {
    return hydrateVisual({
      status: 'proved',
      cached: true,
      verdict: {
        proved: true,
        axioms: [],
        unconfined: true,
        stages_ms: { contracts: 14, typing: 9, theorem: 22, verdict: 11, run: 8 },
        summary: 'Preview render: Lambertian + specular sphere shaded in P3 PPM.',
      },
      stdout: buildRayTracerPpm(),
      stderr: '',
      exit_code: 0,
      diagnostics: [],
      assembly: `shade:\n  xorps xmm1, xmm1\n  maxss xmm0, xmm1\n  movss xmm2, [rip + .one]\n  minss xmm0, xmm2\n  mulss xmm0, [rip + .255]\n  cvttss2si eax, xmm0\n  ret`,
      rattle_commit: 'preview',
    });
  }

  if (slug === 'game-of-life') {
    return hydrateVisual({
      status: 'proved',
      cached: true,
      verdict: {
        proved: true,
        axioms: [],
        unconfined: true,
        stages_ms: { contracts: 12, typing: 8, theorem: 19, verdict: 10, run: 5 },
        summary: 'Preview simulation: 20 toroidal Game of Life generations.',
      },
      stdout: buildLifeFrames(),
      stderr: '',
      exit_code: 0,
      diagnostics: [],
      assembly: `wrap:\n  mov rax, rdi\n  xor rdx, rdx\n  div rsi\n  mov rax, rdx\n  ret`,
      rattle_commit: 'preview',
    });
  }

  if (slug === 'lunar-lander') {
    return hydrateVisual({
      status: 'proved',
      cached: true,
      verdict: {
        proved: true,
        axioms: [],
        unconfined: true,
        stages_ms: { contracts: 11, typing: 7, theorem: 17, verdict: 9, run: 4 },
        summary: 'Preview telemetry: soft powered descent to lunar pad.',
      },
      stdout: buildLanderTelemetry(),
      stderr: '',
      exit_code: 0,
      diagnostics: [],
      assembly: `clamp_altitude:\n  xorps xmm1, xmm1\n  maxss xmm0, xmm1\n  ret`,
      rattle_commit: 'preview',
    });
  }

  // Detect obvious break-it mutations in offline preview so the "Aha!" still works
  const mainSrc = files['src/main.rt'] || files['main.antt'] || '';
  if (mainSrc.includes('requires { d >= 0 }') || mainSrc.includes('<= 4') || mainSrc.includes('*slot = 8;')) {
    return {
      status: 'proof_failed',
      cached: true,
      verdict: {
        proved: false,
        axioms: [],
        unconfined: false,
        stages_ms: { contracts: 12, typing: 9, theorem: 28, verdict: 6 },
        summary: 'Contract obligation could not be discharged.',
      },
      stdout: '',
      stderr: 'error[E-PROOF]: failed to prove obligation in src/main.rt',
      exit_code: 1,
      diagnostics: [
        {
          file: 'src/main.rt',
          line: 4,
          col: 5,
          severity: 'error',
          stage: 'theorem',
          message: 'Unproved obligation — precondition is too weak or postcondition violated.',
        },
      ],
      assembly: '',
      rattle_commit: 'preview',
    };
  }

  return {
    status: 'proved',
    cached: true,
    verdict: {
      proved: true,
      axioms: [],
      unconfined: mainSrc.includes('#[unconfined]'),
      stages_ms: { contracts: 15, typing: 10, theorem: 25, verdict: 12, run: 2 },
      summary: 'Offline preview verdict (connect backend API for live proofs).',
    },
    stdout: 'Preview mode — connect /api/v1/execute for live Rattle output.\n',
    stderr: '',
    exit_code: 0,
    diagnostics: [],
    assembly: `main:\n  xor eax, eax\n  ret`,
    rattle_commit: 'preview',
  };
}
