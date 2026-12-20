import React, { useState, useRef, useEffect } from 'react';
import {
  Play,
  Share2,
  Sun,
  Moon,
  HelpCircle,
  PanelLeft,
  Check,
  Copy,
  Square,
  ShieldCheck,
  ShieldAlert,
  ShieldOff,
  Loader2,
} from 'lucide-react';
import type {
  ExecutionMode,
  ExecutionResult,
  PipelineStage,
  StageEvent,
  ThemeMode,
} from '../types';

interface TopBarProps {
  mode: ExecutionMode;
  onModeChange: (mode: ExecutionMode) => void;
  running: boolean;
  isPlayableDemo: boolean;
  isStandaloneAntt: boolean;
  onRun: () => void;
  onCancel: () => void;
  stageEvent: StageEvent | null;
  result: ExecutionResult | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenExplainer: () => void;
  onShare: () => Promise<string | null>;
  apiOffline?: boolean;
}

const PROOF_STAGES: { id: PipelineStage; label: string }[] = [
  { id: 'contracts', label: 'Contracts' },
  { id: 'typing', label: 'Typing' },
  { id: 'theorem', label: 'Theorem' },
  { id: 'verdict', label: 'Verdict' },
];

const FAST_STAGES: { id: PipelineStage; label: string }[] = [
  { id: 'compiling', label: 'Compile' },
  { id: 'running', label: 'Run' },
];

const ANTT_STAGES: { id: PipelineStage; label: string }[] = [
  { id: 'typing', label: 'Elaborate' },
  { id: 'theorem', label: 'Check' },
];

export const TopBar: React.FC<TopBarProps> = ({
  mode,
  onModeChange,
  running,
  isPlayableDemo,
  isStandaloneAntt,
  onRun,
  onCancel,
  stageEvent,
  result,
  theme,
  onToggleTheme,
  sidebarOpen,
  onToggleSidebar,
  onOpenExplainer,
  onShare,
  apiOffline,
}) => {
  const [shareOpen, setShareOpen] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareErr, setShareErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!shareOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShareOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShareOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [shareOpen]);

  const handleShareClick = async () => {
    if (shareOpen) {
      setShareOpen(false);
      return;
    }
    setShareOpen(true);
    setShareErr(null);
    setCopied(false);
    setShareBusy(true);
    try {
      const url = await onShare();
      setShareUrl(url);
      if (url && navigator.clipboard) {
        await navigator.clipboard.writeText(url).catch(() => {});
        setCopied(true);
      }
    } catch (err) {
      setShareErr(err instanceof Error ? err.message : 'Unable to create permalink.');
    } finally {
      setShareBusy(false);
    }
  };

  const handleCopyShare = async () => {
    if (!shareUrl || !navigator.clipboard) return;
    await navigator.clipboard.writeText(shareUrl).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const activeStages =
    mode === 'fast_run'
      ? FAST_STAGES
      : mode === 'antt_check'
        ? ANTT_STAGES
        : PROOF_STAGES;

  const currentStageIdx = stageEvent
    ? activeStages.findIndex((s) => s.id === stageEvent.stage)
    : -1;

  const progressFraction = running
    ? stageEvent?.stage === 'queued'
      ? 0.08
      : stageEvent?.stage === 'running' && mode === 'prove_and_run'
        ? 1
        : currentStageIdx >= 0
          ? (currentStageIdx + 1) / activeStages.length
          : 0.12
    : result
      ? 1
      : 0;

  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const shortcutLabel = isMac ? '⌘↵' : 'Ctrl+↵';

  const primaryLabel =
    mode === 'antt_check'
      ? 'Check AnTT'
      : isPlayableDemo
        ? mode === 'fast_run'
          ? 'Compile & Play'
          : 'Prove & Play'
        : mode === 'prove_and_run'
          ? 'Prove & Run'
          : 'Fast Run';

  return (
    <header className="relative flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line bg-canvas px-2.5 sm:px-3.5 select-none z-20">
      {/* Left: Drawer toggle + Brand Wordmark */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          className="hidden md:flex h-7 w-7 items-center justify-center border border-transparent text-muted hover:bg-surface-elevated hover:text-ink transition-colors cursor-pointer"
        >
          <PanelLeft className="h-4 w-4" strokeWidth={1.75} />
        </button>

        <a
          href="/"
          className="flex items-center gap-2 shrink-0 text-ink hover:opacity-90 transition-opacity"
          title="Rattle Playground"
        >
          {/* Custom minimal geometric monochrome SVG mark */}
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="square"
            strokeLinejoin="miter"
            aria-hidden="true"
            className="text-accent shrink-0"
          >
            <rect x="3" y="3" width="18" height="18" />
            <path d="M8 16L16 8" />
            <path d="M9 8h7v7" />
          </svg>
          <span className="hidden sm:inline text-[14px] font-semibold tracking-tight leading-none">
            rattle
          </span>
          <span className="hidden sm:inline-block border border-line px-1.5 py-0.5 text-[11px] font-normal text-muted leading-none tracking-wide uppercase">
            playground
          </span>
        </a>

        {/* Mode Segmented Control */}
        <div
          role="radiogroup"
          aria-label="Execution mode"
          className="hidden sm:flex items-center ml-2 border border-line bg-surface p-0.5"
        >
          {(
            [
              { id: 'prove_and_run', label: 'Prove & Run' },
              { id: 'fast_run', label: 'Fast Run' },
              { id: 'antt_check', label: 'AnTT Check' },
            ] as const
          ).map((item) => {
            const active = mode === item.id;
            const disabled = isStandaloneAntt && item.id !== 'antt_check';
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                title={
                  disabled
                    ? 'Standalone .antt proof — checked with AnTT Check (no src/main.rt)'
                    : undefined
                }
                onClick={() => {
                  if (!disabled) onModeChange(item.id);
                }}
                className={`px-2.5 py-1 text-[12px] leading-none transition-colors ${
                  disabled
                    ? 'text-muted opacity-40 cursor-not-allowed'
                    : active
                      ? 'bg-surface-elevated text-ink font-semibold cursor-pointer'
                      : 'text-muted hover:text-ink cursor-pointer'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Compact Mobile Mode Select */}
        <select
          aria-label="Execution mode"
          value={mode}
          onChange={(e) => onModeChange(e.target.value as ExecutionMode)}
          className="sm:hidden h-7 shrink-0 whitespace-nowrap border border-line bg-surface px-1.5 text-[11px] text-ink font-semibold focus:border-accent"
        >
          <option value="prove_and_run" disabled={isStandaloneAntt}>
            Prove
          </option>
          <option value="fast_run" disabled={isStandaloneAntt}>
            Fast
          </option>
          <option value="antt_check">AnTT</option>
        </select>
      </div>

      {/* Center: Proof Pipeline Verdict Stepper (Single Designed Motion Moment) */}
      <div className="hidden md:flex items-center gap-2 min-w-0">
        {running ? (
          <div className="flex items-center gap-2 border border-line bg-surface px-2.5 py-1">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent shrink-0" strokeWidth={2} />
            <div className="flex items-center gap-1.5 text-[12px] font-mono-math">
              {stageEvent?.stage === 'queued' ? (
                <span className="text-muted tabular-nums">
                  Queued
                  {stageEvent.queue_position ? ` #${stageEvent.queue_position}` : ''}
                </span>
              ) : (
                activeStages.map((s, idx) => {
                  const isActive = s.id === stageEvent?.stage;
                  const isDone =
                    currentStageIdx > idx ||
                    (mode === 'prove_and_run' && stageEvent?.stage === 'running');
                  return (
                    <React.Fragment key={s.id}>
                      {idx > 0 && <span className="text-line">→</span>}
                      <span
                        className={
                          isActive
                            ? 'text-accent font-semibold'
                            : isDone
                              ? 'text-proved'
                              : 'text-muted'
                        }
                      >
                        {s.label}
                      </span>
                    </React.Fragment>
                  );
                })
              )}
              {stageEvent?.elapsed_ms !== undefined && stageEvent.elapsed_ms > 0 && (
                <span className="ml-1 text-muted tabular-nums">
                  {(stageEvent.elapsed_ms / 1000).toFixed(1)}s
                </span>
              )}
            </div>
          </div>
        ) : result ? (
          <VerdictPill result={result} apiOffline={apiOffline} />
        ) : (
          <span className="text-[12px] text-muted hidden xl:inline">
            Ready — press {shortcutLabel}
          </span>
        )}
      </div>

      {/* Right: Primary CTA + Utilities */}
      <div className="flex items-center gap-1.5 shrink-0">
        {running ? (
          <button
            type="button"
            onClick={onCancel}
            className="flex h-7 items-center gap-1.5 border border-line bg-surface-elevated px-2.5 text-[12px] font-semibold text-ink hover:border-failed hover:text-failed transition-colors cursor-pointer"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onRun}
            className="flex h-7 items-center gap-1.5 bg-accent px-3 text-[12px] font-semibold text-accent-ink hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} />
            <span>{primaryLabel}</span>
            <kbd className="hidden sm:inline font-mono-math text-[10px] opacity-75 ml-0.5 tabular-nums">
              {shortcutLabel}
            </kbd>
          </button>
        )}

        {/* Share */}
        <div className="relative" ref={popoverRef}>
          <button
            type="button"
            onClick={handleShareClick}
            title="Share permalink"
            aria-label="Share permalink"
            className="flex h-7 items-center gap-1.5 border border-line bg-surface px-2 text-[12px] text-ink hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <Share2 className="h-3.5 w-3.5 text-muted" strokeWidth={1.75} />
            <span className="hidden sm:inline">Share</span>
          </button>

          {shareOpen && (
            <div className="popover-surface absolute right-0 top-9 w-72 p-3 z-50">
              <div className="text-[12px] font-semibold text-ink mb-2">
                Share snippet
              </div>
              {shareBusy ? (
                <div className="flex items-center gap-2 text-[12px] text-muted py-1">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Saving immutable permalink...</span>
                </div>
              ) : shareErr ? (
                <div className="text-[12px] text-failed leading-snug">
                  {shareErr}
                </div>
              ) : shareUrl ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      readOnly
                      value={shareUrl}
                      className="w-full border border-line bg-surface px-2 py-1 text-[12px] font-mono-math text-ink"
                    />
                    <button
                      type="button"
                      onClick={handleCopyShare}
                      title="Copy permalink"
                      className="flex h-7 w-7 shrink-0 items-center justify-center border border-line bg-surface hover:bg-surface-elevated text-ink cursor-pointer"
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5 text-proved" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <div className="text-[11px] text-muted">
                    {copied
                      ? 'Permalink copied to clipboard.'
                      : 'Results are cached by content hash.'}
                  </div>
                </div>
              ) : (
                <div className="text-[12px] text-muted">
                  No permalink returned.
                </div>
              )}
            </div>
          )}
        </div>

        {/* About / Explainer */}
        <button
          type="button"
          onClick={onOpenExplainer}
          title="What is Rattle?"
          aria-label="What is Rattle?"
          className="flex h-7 items-center gap-1.5 border border-line bg-surface px-2 text-[12px] text-ink hover:bg-surface-elevated transition-colors cursor-pointer"
        >
          <HelpCircle className="h-3.5 w-3.5 text-muted" strokeWidth={1.75} />
          <span className="hidden xl:inline">What is Rattle</span>
        </button>

        {/* Theme toggle */}
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="flex h-7 w-7 items-center justify-center border border-line bg-surface text-muted hover:bg-surface-elevated hover:text-ink transition-colors cursor-pointer"
        >
          {theme === 'dark' ? (
            <Sun className="h-3.5 w-3.5" strokeWidth={1.75} />
          ) : (
            <Moon className="h-3.5 w-3.5" strokeWidth={1.75} />
          )}
        </button>

        {/* GitHub */}
        <a
          href="https://github.com/Mereithhh/rattle-playground"
          target="_blank"
          rel="noopener noreferrer"
          title="GitHub repository"
          aria-label="GitHub repository"
          className="hidden sm:flex h-7 w-7 items-center justify-center border border-line bg-surface text-muted hover:bg-surface-elevated hover:text-ink transition-colors"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2z" />
          </svg>
        </a>
      </div>

      {/* Slim 2px hairline progress rail along bottom of TopBar */}
      <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] overflow-hidden">
        <div
          className="verdict-stepper-bar h-full"
          style={{
            width: `${Math.round(progressFraction * 100)}%`,
            backgroundColor: running
              ? 'var(--accent)'
              : result?.status === 'proved'
                ? 'var(--verdict-proved)'
                : result?.status === 'unproved_ok'
                  ? 'var(--verdict-warning)'
                  : result
                    ? 'var(--verdict-failed)'
                    : 'transparent',
            opacity: running ? 1 : result ? 0.85 : 0,
          }}
        />
      </div>
    </header>
  );
};

const VerdictPill: React.FC<{ result: ExecutionResult; apiOffline?: boolean }> = ({
  result,
  apiOffline,
}) => {
  const axiomCount = result.verdict?.axioms?.length ?? 0;

  if (result.status === 'proved') {
    return (
      <div
        className="verdict-pill-snap flex items-center gap-1.5 border px-2.5 py-1 text-[11px] font-semibold tracking-wide uppercase tabular-nums"
        style={{
          color: 'var(--verdict-proved)',
          borderColor: 'var(--verdict-proved)',
          backgroundColor: 'var(--verdict-proved-soft)',
        }}
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
        <span>
          PROVED · {axiomCount} {axiomCount === 1 ? 'AXIOM' : 'AXIOMS'}
        </span>
        {result.cached && (
          <span className="ml-0.5 text-[10px] opacity-75 font-normal">
            {apiOffline ? 'PREVIEW' : 'CACHED'}
          </span>
        )}
      </div>
    );
  }

  if (result.status === 'unproved_ok') {
    return (
      <div
        className="verdict-pill-snap flex items-center gap-1.5 border px-2.5 py-1 text-[11px] font-semibold tracking-wide uppercase tabular-nums"
        style={{
          color: 'var(--verdict-warning)',
          borderColor: 'var(--verdict-warning)',
          backgroundColor: 'var(--verdict-warning-soft)',
        }}
      >
        <ShieldOff className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
        <span>UNPROVED</span>
        {apiOffline && (
          <span className="ml-0.5 text-[10px] opacity-75 font-normal">PREVIEW</span>
        )}
      </div>
    );
  }

  const label =
    result.status === 'proof_failed'
      ? 'PROOF FAILED'
      : result.status === 'compile_error'
        ? 'COMPILE ERROR'
        : result.status === 'timeout'
          ? 'TIMED OUT'
          : 'RUNTIME ERROR';

  return (
    <div
      className="verdict-pill-snap flex items-center gap-1.5 border px-2.5 py-1 text-[11px] font-semibold tracking-wide uppercase tabular-nums"
      style={{
        color: 'var(--verdict-failed)',
        borderColor: 'var(--verdict-failed)',
        backgroundColor: 'var(--verdict-failed-soft)',
      }}
    >
      <ShieldAlert className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
      <span>{label}</span>
    </div>
  );
};
