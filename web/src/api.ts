import type {
  ExecuteAcceptedResponse,
  ExecuteRequest,
  ExecutionResult,
  GridFrame,
  HealthResponse,
  LessonsPayload,
  ShareResponse,
  SnippetResponse,
  StageEvent,
  TelemetryPoint,
  VisualOutput,
} from './types';

const API_BASE = '/api/v1';

export class ApiError extends Error {
  status: number;
  recovery?: string;

  constructor(message: string, status: number, recovery?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.recovery = recovery;
  }
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/health`, { signal });
  if (!res.ok) {
    throw new ApiError(`Health check failed (${res.status})`, res.status);
  }
  return res.json();
}

export async function fetchLessons(signal?: AbortSignal): Promise<LessonsPayload> {
  const res = await fetch(`${API_BASE}/lessons`, { signal });
  if (!res.ok) {
    throw new ApiError(`Failed to load lessons (${res.status})`, res.status);
  }
  const data = await res.json();
  const rawLessons = Array.isArray(data.lessons) ? data.lessons : [];
  const rawDemos = Array.isArray(data.demos)
    ? data.demos
    : Array.isArray(data.examples)
      ? data.examples
      : [];

  return {
    lessons: rawLessons.map(normalizeLesson),
    demos: rawDemos.map(normalizeDemo),
    rattle_commit: data.rattle_commit,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeLesson(raw: any): LessonsPayload['lessons'][number] {
  const patch = raw.break_it_patch
    ? {
        file: raw.break_it_patch.file || 'src/main.rt',
        find: raw.break_it_patch.find ?? raw.break_it_patch.target,
        replace: raw.break_it_patch.replace ?? raw.break_it_patch.replacement,
        content: raw.break_it_patch.content,
        label: raw.break_it_patch.label,
      }
    : undefined;
  return {
    slug: raw.slug || raw.id,
    order: Number(raw.order ?? 1),
    title: raw.title || 'Untitled lesson',
    subtitle: raw.subtitle,
    concept: raw.concept || raw.subtitle || raw.dialect || 'rattle',
    mode: raw.mode || 'prove_and_run',
    dialect: raw.dialect || 'rattle',
    prompt: raw.prompt || raw.prompt_md || '',
    what_this_proves:
      raw.what_this_proves ||
      (raw.expected_verdict === 'proved'
        ? 'All contract obligations and memory-safety checks are proved statically before native codegen.'
        : 'Runs directly against the Rattle compiler.'),
    break_it_prompt: raw.break_it_prompt || raw.break_it_challenge || '',
    break_it_patch: patch,
    files: raw.files || {},
    expected_verdict: raw.expected_verdict,
    highlight_asm: raw.highlight_asm ?? (raw.id === 'bounds-elimination'),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeDemo(raw: any): LessonsPayload['demos'][number] {
  const vis = raw.visual_hint || raw.visual_kind || 'none';
  const patch = raw.break_it_patch
    ? {
        file: raw.break_it_patch.file || (raw.files?.['main.antt'] ? 'main.antt' : 'src/main.rt'),
        find: raw.break_it_patch.find ?? raw.break_it_patch.target,
        replace: raw.break_it_patch.replace ?? raw.break_it_patch.replacement,
        content: raw.break_it_patch.content,
        label: raw.break_it_patch.label,
      }
    : undefined;
  return {
    slug: raw.slug || raw.id,
    title: raw.title || 'Demo',
    category: raw.category === 'graphics' || raw.category === 'simulation' || raw.category === 'systems' || raw.category === 'proof' ? raw.category : 'game',
    tagline: raw.tagline || raw.subtitle || raw.description || '',
    description: raw.description || raw.prompt_md || raw.subtitle || '',
    mode: raw.mode || 'prove_and_run',
    dialect: raw.dialect || 'rattle',
    files: raw.files || {},
    playable: Boolean(raw.playable),
    visual_hint: vis === 'telemetry' ? 'lander' : vis,
    featured: raw.featured ?? true,
    what_this_proves: raw.what_this_proves,
    break_it_prompt: raw.break_it_prompt || raw.break_it_challenge || undefined,
    break_it_patch: patch,
  };
}

export interface ExecuteHandlers {
  onStage?: (event: StageEvent) => void;
  onAccepted?: (accepted: ExecuteAcceptedResponse) => void;
  signal?: AbortSignal;
}

/**
 * Executes code via POST /api/v1/execute.
 * Handles both immediate 200 OK cache hits and 202 Accepted SSE streams.
 */
export async function executeCode(
  req: ExecuteRequest,
  handlers: ExecuteHandlers = {},
): Promise<ExecutionResult> {
  const res = await fetch(`${API_BASE}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...req,
      include_asm: req.include_asm ?? true,
    }),
    signal: handlers.signal,
  });

  if (res.status === 429) {
    const body = await safeJson(res);
    throw new ApiError(
      body?.error || 'Proof queue is currently full.',
      429,
      'Switch to Fast Run (--unproved) or retry in 10 seconds.',
    );
  }

  if (!res.ok) {
    const body = await safeJson(res);
    throw new ApiError(
      body?.error || `Execution request failed (${res.status})`,
      res.status,
      body?.recovery || 'Check your code for disallowed FFI or oversized files.',
    );
  }

  if (res.status === 200) {
    const result: ExecutionResult = await res.json();
    return hydrateVisual(result);
  }

  if (res.status === 202) {
    const accepted: ExecuteAcceptedResponse = await res.json();
    handlers.onAccepted?.(accepted);
    handlers.onStage?.({
      stage: 'queued',
      elapsed_ms: 0,
      queue_position: accepted.queue_position,
    });
    const streamResult = await consumeSseStream(
      accepted.stream_url || `${API_BASE}/jobs/${accepted.job_id}/stream`,
      handlers.onStage,
      handlers.signal,
    );
    if (!streamResult.job_id) {
      streamResult.job_id = accepted.job_id;
    }
    return hydrateVisual(streamResult);
  }

  throw new ApiError(`Unexpected response status ${res.status}`, res.status);
}

async function consumeSseStream(
  url: string,
  onStage?: (event: StageEvent) => void,
  signal?: AbortSignal,
): Promise<ExecutionResult> {
  return new Promise<ExecutionResult>((resolve, reject) => {
    const es = new EventSource(url);
    let settled = false;

    const cleanup = () => {
      es.close();
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new DOMException('Execution cancelled', 'AbortError'));
      }
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    es.addEventListener('stage', (ev: MessageEvent) => {
      try {
        const payload: StageEvent = JSON.parse(ev.data);
        onStage?.(payload);
      } catch {
        // Ignore malformed progress ticks
      }
    });

    es.addEventListener('complete', (ev: MessageEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        const payload: ExecutionResult = JSON.parse(ev.data);
        resolve(payload);
      } catch {
        reject(new ApiError('Malformed completion payload from server', 502));
      }
    });

    es.addEventListener('error', (ev: Event) => {
      if (settled) return;
      const msgEvent = ev as MessageEvent;
      if (typeof msgEvent.data === 'string' && msgEvent.data.length > 0) {
        settled = true;
        cleanup();
        try {
          const err = JSON.parse(msgEvent.data);
          reject(new ApiError(err.error || 'Sandbox stream error', 500));
        } catch {
          reject(new ApiError(msgEvent.data, 500));
        }
        return;
      }
      if (es.readyState === EventSource.CLOSED) {
        settled = true;
        cleanup();
        reject(new ApiError('Connection to proof stream closed unexpectedly', 502));
      }
    });
  });
}

export async function shareSnippet(payload: {
  mode: ExecuteRequest['mode'];
  dialect: ExecuteRequest['dialect'];
  files: ExecuteRequest['files'];
  title?: string;
}): Promise<ShareResponse> {
  const res = await fetch(`${API_BASE}/share`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await safeJson(res);
    throw new ApiError(body?.error || `Failed to share snippet (${res.status})`, res.status);
  }
  return res.json();
}

export async function fetchSnippet(id: string, signal?: AbortSignal): Promise<SnippetResponse> {
  const res = await fetch(`${API_BASE}/share/${encodeURIComponent(id)}`, { signal });
  if (!res.ok) {
    throw new ApiError(`Snippet "${id}" not found`, res.status);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = await res.json();
  const rawResult = data.result ?? data.cached_result;
  return {
    id: data.id,
    title: data.title,
    mode: data.mode,
    dialect: data.dialect,
    files: data.files || {},
    created_at: data.created_at ?? 0,
    views: data.views,
    result: rawResult ? hydrateVisual(rawResult) : undefined,
  };
}

export async function preparePlaySession(req: {
  mode: ExecuteRequest['mode'];
  dialect: ExecuteRequest['dialect'];
  files: ExecuteRequest['files'];
}): Promise<string> {
  const res = await fetch(`${API_BASE}/play/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...req, include_asm: false }),
  });
  if (!res.ok) {
    const body = await safeJson(res);
    throw new ApiError(body?.error || `Failed to prepare live session (${res.status})`, res.status);
  }
  const data = await res.json();
  return data.job_id as string;
}

export function getPlayWebSocketUrl(jobId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${API_BASE}/play/${encodeURIComponent(jobId)}`;
}

async function safeJson(res: Response): Promise<Record<string, string> | null> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Parses structured stdout markers (@FRAME, @PPM, @TELEMETRY) as defined in SPEC §14
 * whenever the backend has not already attached a parsed `visual` object.
 */
export function parseVisualFromStdout(stdout: string): VisualOutput | undefined {
  if (!stdout) return undefined;
  const lines = stdout.split(/\r?\n/);

  // 1. Check @FRAME protocol
  const frames: GridFrame[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith('@FRAME ')) continue;
    const parsed = parseFrameLine(line);
    if (parsed) frames.push(parsed);
  }
  if (frames.length > 0) {
    const first = frames[0];
    const joined = first.rows.join('');
    const isPlatformer =
      joined.includes('P') ||
      joined.includes('=') ||
      joined.includes('F') ||
      joined.includes('o') ||
      joined.includes('^') ||
      first.coins !== undefined ||
      first.score !== undefined;
    return {
      kind: 'frames',
      format: isPlatformer ? 'platformer' : 'life',
      width: first.width,
      height: first.height,
      frames,
      fps: isPlatformer ? 6 : 8,
    };
  }

  // 2. Check @PPM protocol
  const ppmIdx = lines.findIndex((l) => l.trim().startsWith('@PPM '));
  if (ppmIdx !== -1) {
    const header = lines[ppmIdx].trim().split(/\s+/);
    const width = Number(header[1]);
    const height = Number(header[2]);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      const dataLines: string[] = [];
      let maxVal = 255;
      for (let i = ppmIdx + 1; i < lines.length; i++) {
        const l = lines[i].trim();
        if (!l || l.startsWith('#')) continue;
        if (l === 'P3') continue;
        if (l.startsWith('@')) break;
        dataLines.push(l);
      }
      const tokens = dataLines.join(' ').trim().split(/\s+/).map(Number);
      // Support optional header (w h maxVal) or just (maxVal) before RGB triplets
      let offset = 0;
      const expected = width * height * 3;
      if (tokens.length === expected + 3 && tokens[0] === width && tokens[1] === height) {
        maxVal = tokens[2] || 255;
        offset = 3;
      } else if (tokens.length === expected + 1) {
        maxVal = tokens[0] || 255;
        offset = 1;
      }
      if (tokens.length >= expected + offset) {
        return {
          kind: 'ppm',
          width,
          height,
          max_val: maxVal,
          pixels: tokens.slice(offset, offset + expected),
        };
      }
    }
  }

  // 3. Check @TELEMETRY protocol
  const telemetry: TelemetryPoint[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith('@TELEMETRY ')) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 6) {
      const tick = Number(parts[1]);
      const altitude = Number(parts[2]);
      const velocity = Number(parts[3]);
      const fuel = Number(parts[4]);
      const thrust = Number(parts[5]);
      if (
        Number.isFinite(tick) &&
        Number.isFinite(altitude) &&
        Number.isFinite(velocity)
      ) {
        telemetry.push({
          tick,
          altitude,
          velocity,
          fuel: Number.isFinite(fuel) ? fuel : 0,
          thrust: Number.isFinite(thrust) ? thrust : 0,
          status: parts[6] || 'FLYING',
        });
      }
    }
  }
  if (telemetry.length > 0) {
    return {
      kind: 'telemetry',
      format: 'lander',
      frames: telemetry,
      start_altitude: Math.max(...telemetry.map((t) => t.altitude), 100),
      target_velocity: 5,
    };
  }

  return undefined;
}

export function parseFrameLine(line: string): GridFrame | null {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 4 || parts[0] !== '@FRAME') return null;
  const width = Number(parts[1]);
  const height = Number(parts[2]);
  const gridRaw = parts[3];
  if (!Number.isFinite(width) || !Number.isFinite(height) || !gridRaw) return null;
  const rows = gridRaw.split('|');
  const frame: GridFrame = { width, height, rows };

  for (let i = 4; i < parts.length; i++) {
    const kv = parts[i].split('=');
    if (kv.length !== 2) continue;
    const [k, v] = kv;
    if (k === 'tick') frame.tick = Number(v);
    else if (k === 'score') frame.score = Number(v);
    else if (k === 'coins') frame.coins = Number(v);
    else if (k === 'status') frame.status = v;
    else if (k === 'gen' || k === 'generation') frame.generation = Number(v);
    else if (k === 'live') frame.live_cells = Number(v);
  }
  return frame;
}

export function hydrateVisual(result: ExecutionResult): ExecutionResult {
  const normalized: ExecutionResult = {
    ...result,
    assembly: result.assembly ?? '',
    diagnostics: Array.isArray(result.diagnostics) ? result.diagnostics : [],
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawVis = result.visual as any;
  if (rawVis) {
    if (rawVis.kind === 'frames' && Array.isArray(rawVis.frames)) {
      // Flatten backend FrameEntry.meta ({ tick, coins, score, status, gen, live })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const frames: GridFrame[] = rawVis.frames.map((f: any) => {
        const meta = f.meta || {};
        return {
          width: f.width ?? rawVis.width,
          height: f.height ?? rawVis.height,
          rows: Array.isArray(f.rows) ? f.rows : [],
          tick: f.tick ?? (meta.tick !== undefined ? Number(meta.tick) : undefined),
          score: f.score ?? (meta.score !== undefined ? Number(meta.score) : undefined),
          coins: f.coins ?? (meta.coins !== undefined ? Number(meta.coins) : undefined),
          status: f.status ?? meta.status,
          generation:
            f.generation ??
            (meta.gen !== undefined
              ? Number(meta.gen)
              : meta.generation !== undefined
                ? Number(meta.generation)
                : undefined),
          live_cells:
            f.live_cells ??
            (meta.live !== undefined
              ? Number(meta.live)
              : meta.live_cells !== undefined
                ? Number(meta.live_cells)
                : undefined),
        };
      });
      return {
        ...normalized,
        visual: {
          kind: 'frames',
          format: rawVis.format === 'platformer' ? 'platformer' : 'life',
          width: rawVis.width,
          height: rawVis.height,
          frames,
          interactive: rawVis.interactive,
          fps: rawVis.fps,
        },
      };
    }

    if (rawVis.kind === 'telemetry') {
      const list = Array.isArray(rawVis.frames)
        ? rawVis.frames
        : Array.isArray(rawVis.samples)
          ? rawVis.samples
          : [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const frames: TelemetryPoint[] = list.map((s: any) => ({
        tick: Number(s.tick ?? 0),
        altitude: Number(s.altitude ?? s.alt ?? 0),
        velocity: Number(s.velocity ?? s.vel ?? 0),
        fuel: Number(s.fuel ?? 0),
        thrust: Number(s.thrust ?? 0),
        status: s.status || 'FLYING',
      }));
      return {
        ...normalized,
        visual: {
          kind: 'telemetry',
          format: 'lander',
          frames,
          start_altitude:
            rawVis.start_altitude ?? Math.max(...frames.map((t) => t.altitude), 100),
          target_velocity: rawVis.target_velocity ?? 5,
        },
      };
    }

    if (rawVis.kind === 'ppm') {
      return {
        ...normalized,
        visual: {
          kind: 'ppm',
          width: rawVis.width,
          height: rawVis.height,
          max_val: rawVis.max_val ?? 255,
          data: rawVis.data,
          pixels: rawVis.pixels,
        },
      };
    }
    return normalized;
  }

  const parsed = parseVisualFromStdout(normalized.stdout);
  if (!parsed) return normalized;
  return { ...normalized, visual: parsed };
}
