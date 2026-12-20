export type ExecutionMode = 'prove_and_run' | 'fast_run' | 'antt_check';

export type Dialect = 'rattle' | 'rust';

export type FileMap = Record<string, string>;

export type ExecutionStatus =
  | 'proved'
  | 'proof_failed'
  | 'compile_error'
  | 'runtime_error'
  | 'timeout'
  | 'unproved_ok';

export type PipelineStage =
  | 'queued'
  | 'contracts'
  | 'typing'
  | 'theorem'
  | 'verdict'
  | 'compiling'
  | 'running';

export interface StageEvent {
  stage: PipelineStage;
  elapsed_ms: number;
  queue_position?: number;
}

export interface Diagnostic {
  file: string;
  line: number;
  col: number;
  end_line?: number;
  end_col?: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
  stage?: string;
}

export interface ProofVerdict {
  proved: boolean;
  axioms: string[];
  unconfined: boolean;
  stages_ms: Partial<Record<PipelineStage | 'run' | 'total', number>>;
  summary?: string;
}

export interface GridFrame {
  width: number;
  height: number;
  rows: string[];
  tick?: number;
  score?: number;
  coins?: number;
  status?: 'PLAY' | 'WIN' | 'OVER' | string;
  generation?: number;
  live_cells?: number;
}

export interface TelemetryPoint {
  tick: number;
  altitude: number;
  velocity: number;
  fuel: number;
  thrust: number;
  status?: 'FLYING' | 'LANDED' | 'CRASHED' | string;
}

export type VisualOutput =
  | {
      kind: 'frames';
      format: 'platformer' | 'life' | 'grid';
      width: number;
      height: number;
      frames: GridFrame[];
      interactive?: boolean;
      fps?: number;
    }
  | {
      kind: 'ppm';
      width: number;
      height: number;
      max_val?: number;
      /** Raw P3 ASCII RGB string or flat RGB numeric array */
      data?: string;
      pixels?: number[];
    }
  | {
      kind: 'telemetry';
      format?: 'lander' | string;
      frames: TelemetryPoint[];
      target_velocity?: number;
      start_altitude?: number;
    };

export interface ExecutionResult {
  job_id?: string;
  status: ExecutionStatus;
  cached: boolean;
  verdict: ProofVerdict;
  stdout: string;
  stderr: string;
  exit_code: number;
  diagnostics: Diagnostic[];
  assembly: string;
  rattle_commit: string;
  visual?: VisualOutput;
  playable?: boolean;
  play_ws_url?: string;
  error_hint?: string;
}

export interface ExecuteRequest {
  mode: ExecutionMode;
  dialect: Dialect;
  files: FileMap;
  include_asm?: boolean;
  turnstile_token?: string;
}

export interface ExecuteAcceptedResponse {
  job_id: string;
  queue_position: number;
  stream_url: string;
}

export interface BreakItPatch {
  file: string;
  /** Exact substring to replace in `file`, or omit to replace entire file with `content` */
  find?: string;
  replace?: string;
  /** Full replacement content for `file` if `find`/`replace` not provided */
  content?: string;
  label?: string;
}

export interface Lesson {
  slug: string;
  order: number;
  title: string;
  subtitle?: string;
  concept: string;
  mode: ExecutionMode;
  dialect: Dialect;
  /** Concise markdown/plain explanation */
  prompt: string;
  what_this_proves: string;
  break_it_prompt: string;
  break_it_patch?: BreakItPatch;
  files: FileMap;
  expected_verdict?: 'proved' | 'unproved_ok';
  highlight_asm?: boolean;
}

export interface Demo {
  slug: string;
  title: string;
  category: 'game' | 'graphics' | 'simulation' | 'systems' | 'proof';
  tagline: string;
  description: string;
  mode: ExecutionMode;
  dialect: Dialect;
  files: FileMap;
  playable?: boolean;
  visual_hint?: 'platformer' | 'life' | 'ppm' | 'lander' | 'none';
  featured?: boolean;
  what_this_proves?: string;
  break_it_prompt?: string;
  break_it_patch?: BreakItPatch;
}

export interface LessonsPayload {
  lessons: Lesson[];
  demos: Demo[];
  rattle_commit?: string;
}

export interface HealthResponse {
  ok: boolean;
  rattle_commit: string;
  fast_busy: number;
  proof_busy: number;
  proof_queue: number;
  sandbox?: string;
}

export interface ShareResponse {
  id: string;
  url: string;
}

export interface SnippetResponse {
  id: string;
  title?: string;
  mode: ExecutionMode;
  dialect: Dialect;
  files: FileMap;
  created_at: number;
  views?: number;
  result?: ExecutionResult;
}

export type ThemeMode = 'dark' | 'light';
