import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  StepForward,
  Download,
  Gamepad2,
  ShieldCheck,
  Wifi,
  WifiOff,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
} from 'lucide-react';
import type {
  ExecutionResult,
  GridFrame,
  TelemetryPoint,
  ThemeMode,
  VisualOutput,
} from '../types';
import { getPlayWebSocketUrl, parseFrameLine } from '../api';

interface VisualCanvasProps {
  visual: VisualOutput;
  result: ExecutionResult;
  theme: ThemeMode;
  apiOffline?: boolean;
  onPrepareLivePlay?: () => Promise<string | null>;
}

export const VisualCanvas: React.FC<VisualCanvasProps> = ({
  visual,
  result,
  theme,
  apiOffline,
  onPrepareLivePlay,
}) => {
  if (visual.kind === 'frames' && visual.format === 'platformer') {
    return (
      <PlatformerCanvas
        frames={visual.frames}
        width={visual.width}
        height={visual.height}
        defaultFps={visual.fps ?? 6}
        result={result}
        theme={theme}
        apiOffline={apiOffline}
        onPrepareLivePlay={onPrepareLivePlay}
      />
    );
  }

  if (visual.kind === 'frames') {
    return (
      <LifeCanvas
        frames={visual.frames}
        width={visual.width}
        height={visual.height}
        defaultFps={visual.fps ?? 8}
        theme={theme}
      />
    );
  }

  if (visual.kind === 'ppm') {
    return (
      <RayTracerCanvas
        width={visual.width}
        height={visual.height}
        maxVal={visual.max_val ?? 255}
        data={visual.data}
        pixels={visual.pixels}
      />
    );
  }

  return (
    <LunarLanderCanvas
      frames={visual.frames}
      startAltitude={visual.start_altitude ?? 100}
      targetVelocity={visual.target_velocity ?? 5}
      theme={theme}
    />
  );
};

/* =====================================================================
   1. Rattle Jump Platformer (Pixel-Art Canvas + Replay + Live WS Play)
   ===================================================================== */

const PlatformerCanvas: React.FC<{
  frames: GridFrame[];
  width: number;
  height: number;
  defaultFps: number;
  result: ExecutionResult;
  theme: ThemeMode;
  apiOffline?: boolean;
  onPrepareLivePlay?: () => Promise<string | null>;
}> = ({ frames, width, height, defaultFps, result, theme, apiOffline, onPrepareLivePlay }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [mode, setMode] = useState<'replay' | 'live'>('replay');
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [frameIdx, setFrameIdx] = useState(0);

  // Live WS state
  const [wsState, setWsState] = useState<'idle' | 'connecting' | 'connected' | 'closed' | 'error'>('idle');
  const [wsError, setWsError] = useState<string | null>(null);
  const [liveFrame, setLiveFrame] = useState<GridFrame | null>(null);

  const safeFrames = frames.length > 0 ? frames : [{ width, height, rows: [] }];

  // Reset replay when frames change
  useEffect(() => {
    setFrameIdx(0);
    setPlaying(true);
    setMode('replay');
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setWsState('idle');
    setWsError(null);
    setLiveFrame(null);
  }, [frames]);

  // Replay timer
  useEffect(() => {
    if (mode !== 'replay' || !playing || safeFrames.length <= 1) return;
    const ms = Math.max(40, Math.round(1000 / (defaultFps * speed)));
    const id = window.setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % safeFrames.length);
    }, ms);
    return () => window.clearInterval(id);
  }, [mode, playing, safeFrames.length, defaultFps, speed]);

  // Disconnect WS on unmount
  useEffect(() => {
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, []);

  const sendLiveCmd = useCallback((cmd: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(cmd);
    }
  }, []);

  const startLivePlay = useCallback(async () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setMode('live');
    setPlaying(false);
    setWsState('connecting');
    setWsError(null);
    setLiveFrame(safeFrames[0]);

    let freshJobId = result.job_id || null;
    if (onPrepareLivePlay) {
      try {
        freshJobId = await onPrepareLivePlay();
      } catch {
        setWsState('error');
        setWsError('Could not compile live session. Replay mode remains ready.');
        return;
      }
    }
    if (!freshJobId) {
      setWsState('error');
      setWsError('Live session unavailable. Replay mode remains ready.');
      return;
    }

    try {
      const ws = new WebSocket(getPlayWebSocketUrl(freshJobId));
      wsRef.current = ws;
      ws.onopen = () => {
        setWsState('connected');
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        for (const line of ev.data.split(/\r?\n/)) {
          const parsed = parseFrameLine(line);
          if (parsed) setLiveFrame(parsed);
        }
      };
      ws.onerror = () => {
        setWsState('error');
        setWsError('Live session unavailable. Replay mode remains ready.');
      };
      ws.onclose = () => {
        setWsState((prev) => (prev === 'error' ? prev : 'closed'));
      };
    } catch {
      setWsState('error');
      setWsError('Unable to open WebSocket connection.');
    }
  }, [result.job_id, safeFrames, onPrepareLivePlay]);

  const stopLivePlay = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setMode('replay');
    setWsState('idle');
    setPlaying(true);
  }, []);

  // Keyboard controls during live mode
  useEffect(() => {
    if (mode !== 'live' || wsState !== 'connected') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        sendLiveCmd('L');
      } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        sendLiveCmd('R');
      } else if (
        e.key === 'ArrowUp' ||
        e.key === 'w' ||
        e.key === 'W' ||
        e.key === ' '
      ) {
        e.preventDefault();
        sendLiveCmd('J');
      } else if (e.key === 'r' || e.key === 'R') {
        sendLiveCmd('RESET');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, wsState, sendLiveCmd]);

  const currentFrame =
    mode === 'live' && liveFrame
      ? liveFrame
      : safeFrames[Math.min(frameIdx, safeFrames.length - 1)];

  // Draw pixel-art platformer frame
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const tile = 28;
    const cols = currentFrame.width || width;
    const rows = currentFrame.height || height;
    const cw = cols * tile;
    const ch = rows * tile;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== cw * dpr || canvas.height !== ch * dpr) {
      canvas.width = cw * dpr;
      canvas.height = ch * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = theme === 'dark';
    const skyBg = isDark ? '#111317' : '#EEF1F5';
    const gridLine = isDark ? '#1A1E26' : '#E1E5EC';
    const brickMain = isDark ? '#B86228' : '#B85A1E';
    const brickTop = isDark ? '#D97736' : '#D47638';
    const brickShadow = isDark ? '#6E3614' : '#7D3B12';
    const groundMain = isDark ? '#252B36' : '#3C4454';
    const groundTop = isDark ? '#3B4454' : '#5A6275';
    const ink = isDark ? '#E6E9EF' : '#14171F';

    // Sky + subtle drafting grid
    ctx.fillStyle = skyBg;
    ctx.fillRect(0, 0, cw, ch);
    ctx.strokeStyle = gridLine;
    ctx.lineWidth = 1;
    for (let x = 0; x <= cols; x++) {
      ctx.beginPath();
      ctx.moveTo(x * tile + 0.5, 0);
      ctx.lineTo(x * tile + 0.5, ch);
      ctx.stroke();
    }
    for (let y = 0; y <= rows; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * tile + 0.5);
      ctx.lineTo(cw, y * tile + 0.5);
      ctx.stroke();
    }

    const tick = currentFrame.tick ?? frameIdx;

    // Draw tiles
    for (let r = 0; r < rows; r++) {
      const rowStr = currentFrame.rows[r] ?? '';
      for (let c = 0; c < cols; c++) {
        const chTile = rowStr[c] ?? '.';
        const px = c * tile;
        const py = r * tile;

        if (chTile === '#') {
          // Burnished copper brick platform
          ctx.fillStyle = brickMain;
          ctx.fillRect(px + 1, py + 1, tile - 2, tile - 2);
          ctx.fillStyle = brickTop;
          ctx.fillRect(px + 1, py + 1, tile - 2, 4);
          ctx.fillStyle = brickShadow;
          ctx.fillRect(px + 1, py + tile - 4, tile - 2, 3);
          ctx.fillRect(px + 1, py + tile / 2, tile - 2, 1.5);
          ctx.fillRect(px + tile / 2, py + 4, 1.5, tile / 2 - 4);
        } else if (chTile === '=') {
          // Ground block
          ctx.fillStyle = groundMain;
          ctx.fillRect(px, py, tile, tile);
          ctx.fillStyle = groundTop;
          ctx.fillRect(px, py, tile, 4);
          ctx.fillStyle = isDark ? '#1A1E26' : '#2C3340';
          ctx.fillRect(px + 4, py + 10, 6, 4);
          ctx.fillRect(px + 16, py + 18, 6, 4);
        } else if (chTile === 'o') {
          // Gleaming coin with gentle vertical bob
          const bob = Math.sin((tick + c) * 0.7) * 2;
          ctx.fillStyle = '#D49B2A';
          ctx.beginPath();
          ctx.arc(px + tile / 2, py + tile / 2 + bob, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#F5D078';
          ctx.beginPath();
          ctx.arc(px + tile / 2 - 1.5, py + tile / 2 - 1.5 + bob, 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#7A5409';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(px + tile / 2, py + tile / 2 + bob, 7, 0, Math.PI * 2);
          ctx.stroke();
        } else if (chTile === '^') {
          // Spike hazard
          ctx.fillStyle = '#E05252';
          ctx.beginPath();
          ctx.moveTo(px + 3, py + tile - 1);
          ctx.lineTo(px + tile / 2, py + 6);
          ctx.lineTo(px + tile - 3, py + tile - 1);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = '#F29A9A';
          ctx.beginPath();
          ctx.moveTo(px + tile / 2 - 2, py + 12);
          ctx.lineTo(px + tile / 2, py + 7);
          ctx.lineTo(px + tile / 2 + 2, py + 14);
          ctx.closePath();
          ctx.fill();
        } else if (chTile === 'F') {
          // Checkered finish flag
          ctx.fillStyle = ink;
          ctx.fillRect(px + 6, py + 2, 3, tile - 2);
          const fx = px + 9;
          const fy = py + 3;
          for (let fr = 0; fr < 3; fr++) {
            for (let fc = 0; fc < 4; fc++) {
              ctx.fillStyle = (fr + fc) % 2 === 0 ? '#2EA06B' : '#E6E9EF';
              ctx.fillRect(fx + fc * 4, fy + fr * 4, 4, 4);
            }
          }
        } else if (chTile === 'E') {
          // Patrol hazard
          ctx.fillStyle = '#E05252';
          ctx.fillRect(px + 4, py + 8, tile - 8, tile - 10);
          ctx.fillStyle = '#111317';
          ctx.fillRect(px + 8, py + 13, 3, 4);
          ctx.fillRect(px + tile - 11, py + 13, 3, 4);
        } else if (chTile === 'P') {
          // Articulated little jumper sprite
          const step = tick % 2 === 0;
          // Shadow
          ctx.fillStyle = 'rgba(0,0,0,0.28)';
          ctx.fillRect(px + 7, py + tile - 3, tile - 14, 3);
          // Legs
          ctx.fillStyle = isDark ? '#8B93A5' : '#3E4554';
          ctx.fillRect(px + (step ? 8 : 10), py + tile - 8, 4, 6);
          ctx.fillRect(px + (step ? 16 : 14), py + tile - 8, 4, 6);
          // Body
          ctx.fillStyle = '#2EA06B';
          ctx.fillRect(px + 7, py + 11, tile - 14, 11);
          // Head / visor
          ctx.fillStyle = '#E6E9EF';
          ctx.fillRect(px + 8, py + 3, tile - 16, 9);
          ctx.fillStyle = '#14171F';
          ctx.fillRect(px + 15, py + 6, 3, 3);
          // Accent scarf/cap stripe
          ctx.fillStyle = '#D97736';
          ctx.fillRect(px + 7, py + 2, tile - 14, 3);
        }
      }
    }
  }, [currentFrame, width, height, frameIdx, theme]);

  const statusText = currentFrame.status || (frameIdx === safeFrames.length - 1 ? 'WIN' : 'PLAY');

  return (
    <div className="flex h-full flex-col bg-canvas overflow-hidden">
      {/* HUD Strip */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="flex items-center gap-3 text-[12px] font-mono-math tabular-nums">
          <span>
            <span className="text-muted">TICK </span>
            <span className="text-ink font-semibold">{currentFrame.tick ?? frameIdx}</span>
          </span>
          <span>
            <span className="text-muted">COINS </span>
            <span className="text-warning font-semibold">{currentFrame.coins ?? 0}</span>
          </span>
          <span>
            <span className="text-muted">SCORE </span>
            <span className="text-ink font-semibold">{currentFrame.score ?? 0}</span>
          </span>
          <span
            className="border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider"
            style={{
              color:
                statusText === 'WIN'
                  ? 'var(--verdict-proved)'
                  : statusText === 'OVER'
                    ? 'var(--verdict-failed)'
                    : 'var(--ink)',
              borderColor:
                statusText === 'WIN'
                  ? 'var(--verdict-proved)'
                  : statusText === 'OVER'
                    ? 'var(--verdict-failed)'
                    : 'var(--line)',
            }}
          >
            {statusText}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {result.status === 'proved' && (
            <span
              className="hidden sm:inline-flex items-center gap-1 border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider uppercase"
              style={{
                color: 'var(--verdict-proved)',
                borderColor: 'var(--verdict-proved)',
                backgroundColor: 'var(--verdict-proved-soft)',
              }}
            >
              <ShieldCheck className="h-3 w-3" strokeWidth={2} />
              <span>BOUNDS SAFE · PROVED</span>
            </span>
          )}
          {mode === 'replay' ? (
            <button
              type="button"
              onClick={startLivePlay}
              disabled={apiOffline || !result.job_id}
              title={
                !apiOffline && result.job_id
                  ? 'Play interactively via WebSocket'
                  : 'Available when executed on live backend'
              }
              className="flex h-6 items-center gap-1 border border-accent bg-accent/10 px-2 text-[11px] font-semibold text-accent hover:bg-accent hover:text-accent-ink transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              <Gamepad2 className="h-3 w-3" strokeWidth={2} />
              <span>Play Live</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={stopLivePlay}
              className="flex h-6 items-center gap-1 border border-line bg-surface-elevated px-2 text-[11px] font-semibold text-ink hover:border-accent cursor-pointer"
            >
              <span>Back to Replay</span>
            </button>
          )}
        </div>
      </div>

      {/* Viewport */}
      <div className="flex flex-1 min-h-0 flex-col items-center justify-center p-3 overflow-auto">
        <div className="border border-line bg-surface p-1 max-w-full">
          <canvas
            ref={canvasRef}
            className="block max-w-full h-auto"
            style={{ imageRendering: 'pixelated' }}
          />
        </div>

        {/* Live WS Status / Mobile Touch Controls */}
        {mode === 'live' && (
          <div className="mt-3 flex flex-col items-center gap-2 w-full max-w-md">
            <div className="flex items-center gap-2 text-[12px]">
              {wsState === 'connected' ? (
                <span className="flex items-center gap-1 text-proved font-semibold">
                  <Wifi className="h-3.5 w-3.5" />
                  <span>Connected — use Arrows / WASD / Space</span>
                </span>
              ) : wsState === 'connecting' ? (
                <span className="text-muted">Connecting to live sandbox...</span>
              ) : (
                <span className="flex items-center gap-1 text-failed">
                  <WifiOff className="h-3.5 w-3.5" />
                  <span>{wsError || 'Session ended.'}</span>
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => sendLiveCmd('L')}
                className="flex h-9 w-12 items-center justify-center border border-line bg-surface hover:bg-surface-elevated text-ink active:border-accent cursor-pointer"
                aria-label="Move left"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => sendLiveCmd('J')}
                className="flex h-9 w-14 items-center justify-center border border-accent bg-surface hover:bg-surface-elevated text-accent font-semibold active:bg-accent active:text-accent-ink cursor-pointer"
                aria-label="Jump"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => sendLiveCmd('R')}
                className="flex h-9 w-12 items-center justify-center border border-line bg-surface hover:bg-surface-elevated text-ink active:border-accent cursor-pointer"
                aria-label="Move right"
              >
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => sendLiveCmd('RESET')}
                className="flex h-9 px-3 items-center justify-center border border-line bg-surface hover:bg-surface-elevated text-[12px] text-muted hover:text-ink cursor-pointer"
              >
                Restart
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Replay Controls */}
      {mode === 'replay' && safeFrames.length > 1 && (
        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-2">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? 'Pause replay' : 'Play replay'}
            className="flex h-7 w-7 items-center justify-center border border-line bg-surface-elevated text-ink hover:border-accent cursor-pointer"
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              setFrameIdx(0);
              setPlaying(true);
            }}
            aria-label="Restart replay"
            className="flex h-7 w-7 items-center justify-center border border-line bg-surface text-muted hover:text-ink hover:bg-surface-elevated cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <input
            type="range"
            min={0}
            max={safeFrames.length - 1}
            value={frameIdx}
            onChange={(e) => {
              setPlaying(false);
              setFrameIdx(Number(e.target.value));
            }}
            aria-label="Replay frame scrubber"
            className="flex-1 accent-[var(--accent)] cursor-pointer"
          />
          <span className="text-[11px] font-mono-math text-muted tabular-nums w-12 text-right">
            {frameIdx + 1}/{safeFrames.length}
          </span>
          <button
            type="button"
            onClick={() => setSpeed((s) => (s === 1 ? 2 : 1))}
            className="h-7 border border-line bg-surface px-2 text-[11px] font-mono-math text-ink hover:bg-surface-elevated cursor-pointer tabular-nums"
          >
            {speed}x
          </button>
        </div>
      )}
    </div>
  );
};

/* =====================================================================
   2. Conway's Game of Life Canvas
   ===================================================================== */

const LifeCanvas: React.FC<{
  frames: GridFrame[];
  width: number;
  height: number;
  defaultFps: number;
  theme: ThemeMode;
}> = ({ frames, width, height, defaultFps, theme }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<1 | 2 | 4>(1);

  const safeFrames = frames.length > 0 ? frames : [{ width, height, rows: [] }];

  useEffect(() => {
    setFrameIdx(0);
    setPlaying(true);
  }, [frames]);

  useEffect(() => {
    if (!playing || safeFrames.length <= 1) return;
    const ms = Math.max(40, Math.round(1000 / (defaultFps * speed)));
    const id = window.setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % safeFrames.length);
    }, ms);
    return () => window.clearInterval(id);
  }, [playing, safeFrames.length, defaultFps, speed]);

  const current = safeFrames[Math.min(frameIdx, safeFrames.length - 1)];

  let liveCount = current.live_cells ?? 0;
  if (current.live_cells === undefined) {
    for (const row of current.rows) {
      for (const ch of row) {
        if (ch === '#' || ch === 'O' || ch === '*') liveCount++;
      }
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cols = current.width || width;
    const rows = current.height || height;
    const cell = Math.max(6, Math.min(20, Math.floor(460 / Math.max(cols, rows))));
    const cw = cols * cell;
    const ch = rows * cell;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = cw * dpr;
    canvas.height = ch * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = theme === 'dark';
    ctx.fillStyle = isDark ? '#111317' : '#F2F4F7';
    ctx.fillRect(0, 0, cw, ch);

    ctx.strokeStyle = isDark ? '#1E222B' : '#E1E5EC';
    ctx.lineWidth = 1;
    for (let x = 0; x <= cols; x++) {
      ctx.beginPath();
      ctx.moveTo(x * cell + 0.5, 0);
      ctx.lineTo(x * cell + 0.5, ch);
      ctx.stroke();
    }
    for (let y = 0; y <= rows; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * cell + 0.5);
      ctx.lineTo(cw, y * cell + 0.5);
      ctx.stroke();
    }

    ctx.fillStyle = isDark ? '#D97736' : '#B85A1E';
    for (let r = 0; r < rows; r++) {
      const row = current.rows[r] ?? '';
      for (let c = 0; c < cols; c++) {
        const chCell = row[c];
        if (chCell === '#' || chCell === 'O' || chCell === '*') {
          ctx.fillRect(c * cell + 1, r * cell + 1, cell - 2, cell - 2);
        }
      }
    }
  }, [current, width, height, theme]);

  return (
    <div className="flex h-full flex-col bg-canvas overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-3 py-2 text-[12px] font-mono-math tabular-nums">
        <div className="flex items-center gap-3">
          <span>
            <span className="text-muted">GEN </span>
            <span className="text-ink font-semibold">
              {current.generation ?? frameIdx}
            </span>
          </span>
          <span>
            <span className="text-muted">LIVE </span>
            <span className="text-accent font-semibold">{liveCount}</span>
          </span>
          <span className="text-muted">
            {current.width}×{current.height}
          </span>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 items-center justify-center p-3 overflow-auto">
        <div className="border border-line bg-surface p-1">
          <canvas ref={canvasRef} className="block max-w-full h-auto" />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-2">
        <button
          type="button"
          onClick={() => setPlaying((p) => !p)}
          aria-label={playing ? 'Pause simulation' : 'Play simulation'}
          className="flex h-7 w-7 items-center justify-center border border-line bg-surface-elevated text-ink hover:border-accent cursor-pointer"
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => {
            setPlaying(false);
            setFrameIdx((i) => (i + 1) % safeFrames.length);
          }}
          aria-label="Step one generation"
          className="flex h-7 w-7 items-center justify-center border border-line bg-surface text-muted hover:text-ink hover:bg-surface-elevated cursor-pointer"
        >
          <StepForward className="h-3.5 w-3.5" />
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(0, safeFrames.length - 1)}
          value={frameIdx}
          onChange={(e) => {
            setPlaying(false);
            setFrameIdx(Number(e.target.value));
          }}
          className="flex-1 accent-[var(--accent)] cursor-pointer"
        />
        <button
          type="button"
          onClick={() => setSpeed((s) => (s === 1 ? 2 : s === 2 ? 4 : 1))}
          className="h-7 border border-line bg-surface px-2 text-[11px] font-mono-math text-ink hover:bg-surface-elevated cursor-pointer tabular-nums"
        >
          {speed}x
        </button>
      </div>
    </div>
  );
};

/* =====================================================================
   3. Verified Ray Tracer (P3 PPM Decoder + Download PNG)
   ===================================================================== */

const RayTracerCanvas: React.FC<{
  width: number;
  height: number;
  maxVal: number;
  data?: string;
  pixels?: number[];
}> = ({ width, height, maxVal, data, pixels }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = width;
    canvas.height = height;
    const img = ctx.createImageData(width, height);
    const scale = 255 / (maxVal || 255);

    let rgb: number[] = [];
    if (pixels && pixels.length >= width * height * 3) {
      rgb = pixels;
    } else if (data) {
      const tokens = data
        .split(/\r?\n/)
        .filter((l) => !l.trim().startsWith('#'))
        .join(' ')
        .trim()
        .split(/\s+/)
        .filter((t) => t !== 'P3')
        .map(Number);
      const expected = width * height * 3;
      const offset =
        tokens.length >= expected + 3 && tokens[0] === width && tokens[1] === height
          ? 3
          : tokens.length >= expected + 1
            ? 1
            : 0;
      rgb = tokens.slice(offset, offset + expected);
    }

    for (let i = 0; i < width * height; i++) {
      img.data[i * 4] = Math.min(255, Math.max(0, Math.round((rgb[i * 3] ?? 0) * scale)));
      img.data[i * 4 + 1] = Math.min(255, Math.max(0, Math.round((rgb[i * 3 + 1] ?? 0) * scale)));
      img.data[i * 4 + 2] = Math.min(255, Math.max(0, Math.round((rgb[i * 3 + 2] ?? 0) * scale)));
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [width, height, maxVal, data, pixels]);

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement('a');
    a.download = `rattle-raytracer-${width}x${height}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  };

  return (
    <div className="flex h-full flex-col bg-canvas overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-3 py-2 text-[12px] font-mono-math tabular-nums">
        <div className="flex items-center gap-2">
          <span className="border border-line px-1.5 py-0.5 text-[10px] text-muted uppercase">
            PPM P3
          </span>
          <span className="text-ink font-semibold">
            {width} × {height}
          </span>
          <span className="text-muted">({width * height} px)</span>
        </div>
        <button
          type="button"
          onClick={handleDownload}
          className="flex h-6 items-center gap-1 border border-line bg-surface-elevated px-2 text-[11px] font-sans text-ink hover:border-accent cursor-pointer"
        >
          <Download className="h-3 w-3" />
          <span>Download PNG</span>
        </button>
      </div>

      <div className="flex flex-1 min-h-0 items-center justify-center p-4 overflow-auto">
        <div className="w-full max-w-[480px] border border-line bg-surface p-1">
          <canvas
            ref={canvasRef}
            className="block w-full h-auto"
            style={{ imageRendering: 'pixelated', aspectRatio: `${width} / ${height}` }}
          />
        </div>
      </div>
    </div>
  );
};

/* =====================================================================
   4. Lunar Lander Descent Telemetry Viewport
   ===================================================================== */

const LunarLanderCanvas: React.FC<{
  frames: TelemetryPoint[];
  startAltitude: number;
  targetVelocity: number;
  theme: ThemeMode;
}> = ({ frames, startAltitude, targetVelocity, theme }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(true);

  const safeFrames: TelemetryPoint[] =
    frames.length > 0
      ? frames
      : [{ tick: 0, altitude: startAltitude, velocity: 0, fuel: 100, thrust: 0, status: 'FLYING' }];

  useEffect(() => {
    setFrameIdx(0);
    setPlaying(true);
  }, [frames]);

  useEffect(() => {
    if (!playing || safeFrames.length <= 1) return;
    const id = window.setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % safeFrames.length);
    }, 180);
    return () => window.clearInterval(id);
  }, [playing, safeFrames.length]);

  const current = safeFrames[Math.min(frameIdx, safeFrames.length - 1)];
  const maxAlt = Math.max(startAltitude, ...safeFrames.map((f) => f.altitude), 1);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cw = 420;
    const ch = 260;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = cw * dpr;
    canvas.height = ch * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = theme === 'dark';
    ctx.fillStyle = isDark ? '#0E1014' : '#E9ECF2';
    ctx.fillRect(0, 0, cw, ch);

    // Subtle stars (dark) or drafting ticks (light)
    ctx.fillStyle = isDark ? '#2B3242' : '#C9D0DC';
    for (let i = 0; i < 24; i++) {
      const sx = (i * 73 + 17) % cw;
      const sy = (i * 41 + 11) % (ch - 60);
      ctx.fillRect(sx, sy, 2, 2);
    }

    // Altitude ruler on left
    ctx.strokeStyle = isDark ? '#262B36' : '#CBD2DE';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(34, 20);
    ctx.lineTo(34, ch - 38);
    ctx.stroke();

    const groundY = ch - 38;
    // Lunar terrain silhouette
    ctx.fillStyle = isDark ? '#262B36' : '#6A7284';
    ctx.beginPath();
    ctx.moveTo(0, ch);
    ctx.lineTo(0, groundY - 8);
    ctx.lineTo(90, groundY - 14);
    ctx.lineTo(150, groundY);
    ctx.lineTo(270, groundY);
    ctx.lineTo(340, groundY - 16);
    ctx.lineTo(cw, groundY - 6);
    ctx.lineTo(cw, ch);
    ctx.closePath();
    ctx.fill();

    // Landing pad markers
    ctx.fillStyle = '#2EA06B';
    ctx.fillRect(160, groundY - 2, 100, 3);

    // Lander Y position
    const normAlt = Math.max(0, Math.min(1, current.altitude / maxAlt));
    const landerY = groundY - 26 - normAlt * (groundY - 64);
    const landerX = cw / 2;

    // Thrust plume
    if (current.thrust > 0 && current.altitude > 0) {
      const plumeH = 12 + Math.min(28, current.thrust * 6);
      ctx.fillStyle = '#D97736';
      ctx.beginPath();
      ctx.moveTo(landerX - 7, landerY + 18);
      ctx.lineTo(landerX, landerY + 18 + plumeH);
      ctx.lineTo(landerX + 7, landerY + 18);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#F5D078';
      ctx.beginPath();
      ctx.moveTo(landerX - 3, landerY + 18);
      ctx.lineTo(landerX, landerY + 18 + plumeH * 0.6);
      ctx.lineTo(landerX + 3, landerY + 18);
      ctx.closePath();
      ctx.fill();
    }

    // Lander legs
    ctx.strokeStyle = isDark ? '#8B93A5' : '#2E3440';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(landerX - 10, landerY + 14);
    ctx.lineTo(landerX - 18, landerY + 26);
    ctx.moveTo(landerX + 10, landerY + 14);
    ctx.lineTo(landerX + 18, landerY + 26);
    ctx.stroke();

    // Lander body
    ctx.fillStyle = isDark ? '#E6E9EF' : '#14171F';
    ctx.fillRect(landerX - 11, landerY + 2, 22, 14);
    ctx.fillStyle = '#D97736';
    ctx.fillRect(landerX - 11, landerY + 12, 22, 4);
    // Viewport
    ctx.fillStyle = '#8AB4D8';
    ctx.fillRect(landerX - 4, landerY + 5, 8, 4);
  }, [current, maxAlt, theme]);

  const safeVel = Math.abs(current.velocity) <= targetVelocity;

  return (
    <div className="flex h-full flex-col bg-canvas overflow-hidden">
      {/* Gauges Bar */}
      <div className="grid shrink-0 grid-cols-4 divide-x divide-line border-b border-line bg-surface font-mono-math tabular-nums">
        <div className="px-3 py-2">
          <div className="text-[10px] uppercase text-muted">Altitude</div>
          <div className="text-[14px] font-semibold text-ink">
            {current.altitude.toFixed(1)}m
          </div>
        </div>
        <div className="px-3 py-2">
          <div className="text-[10px] uppercase text-muted">Velocity</div>
          <div
            className="text-[14px] font-semibold"
            style={{ color: safeVel ? 'var(--verdict-proved)' : 'var(--verdict-warning)' }}
          >
            {current.velocity.toFixed(1)}m/s
          </div>
        </div>
        <div className="px-3 py-2">
          <div className="text-[10px] uppercase text-muted">Fuel</div>
          <div className="text-[14px] font-semibold text-ink">
            {current.fuel.toFixed(0)}
          </div>
        </div>
        <div className="px-3 py-2">
          <div className="text-[10px] uppercase text-muted">Status</div>
          <div
            className="text-[12px] font-semibold mt-0.5"
            style={{
              color:
                current.status === 'LANDED'
                  ? 'var(--verdict-proved)'
                  : current.status === 'CRASH' || current.status === 'CRASHED'
                    ? 'var(--verdict-failed)'
                    : 'var(--ink)',
            }}
          >
            {current.status || 'FLYING'}
          </div>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 items-center justify-center p-3 overflow-auto">
        <div className="border border-line bg-surface p-1">
          <canvas ref={canvasRef} className="block max-w-full h-auto" />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-2">
        <button
          type="button"
          onClick={() => setPlaying((p) => !p)}
          aria-label={playing ? 'Pause descent' : 'Play descent'}
          className="flex h-7 w-7 items-center justify-center border border-line bg-surface-elevated text-ink hover:border-accent cursor-pointer"
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(0, safeFrames.length - 1)}
          value={frameIdx}
          onChange={(e) => {
            setPlaying(false);
            setFrameIdx(Number(e.target.value));
          }}
          className="flex-1 accent-[var(--accent)] cursor-pointer"
        />
        <span className="text-[11px] font-mono-math text-muted tabular-nums">
          T+{current.tick}
        </span>
      </div>
    </div>
  );
};
