import React, { useEffect } from 'react';
import {
  X,
  ArrowRight,
  Gamepad2,
  BookOpen,
  Sigma,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';

interface WelcomeModalProps {
  open: boolean;
  onDismiss: () => void;
  onStartDemo: (slug: string) => void;
  onStartLesson: (slug: string) => void;
}

export const WelcomeModal: React.FC<WelcomeModalProps> = ({
  open,
  onDismiss,
  onStartDemo,
  onStartLesson,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onDismiss]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onDismiss}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
    >
      <div
        className="popover-surface w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-surface"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-line bg-canvas text-accent">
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
              >
                <rect x="3" y="3" width="18" height="18" />
                <path d="M8 16L16 8" />
                <path d="M9 8h7v7" />
              </svg>
            </div>
            <div className="min-w-0">
              <h2 id="welcome-title" className="text-[17px] font-semibold text-ink leading-tight">
                Welcome to Rattle Playground
              </h2>
              <p className="text-[12px] text-muted mt-0.5 leading-snug">
                Real Anthropic Rattle compiler &amp; AnTT symbolic prover in isolated cloud sandboxes
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close welcome dialog"
            className="flex h-7 w-7 shrink-0 items-center justify-center border border-line text-muted hover:bg-surface-elevated hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* 3 Quick-Start Path Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => onStartDemo('rattle-jump')}
              className="group flex flex-col justify-between text-left border border-line bg-canvas p-3.5 hover:border-accent transition-colors cursor-pointer"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Gamepad2 className="h-4 w-4 text-accent" strokeWidth={1.75} />
                  <span className="border border-line px-1.5 py-0.5 text-[10px] font-mono-math uppercase text-muted">
                    Live Play
                  </span>
                </div>
                <div className="text-[13px] font-semibold text-ink">
                  Play a Verified Game
                </div>
                <p className="text-[12px] text-muted leading-snug">
                  Run <code className="font-mono-math text-ink">Rattle Jump</code>, inspect its bounds-safe proof, and play live via WebSocket.
                </p>
              </div>
              <div className="mt-3 flex items-center gap-1 text-[11px] font-semibold text-accent">
                <span>Open Rattle Jump</span>
                <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => onStartDemo('symbolic-math')}
              className="group flex flex-col justify-between text-left border border-line bg-canvas p-3.5 hover:border-proved transition-colors cursor-pointer"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Sigma className="h-4 w-4 text-proved" strokeWidth={2} />
                  <span className="border border-line px-1.5 py-0.5 text-[10px] font-mono-math uppercase text-proved">
                    AnTT
                  </span>
                </div>
                <div className="text-[13px] font-semibold text-ink">
                  Symbolic Math Proofs
                </div>
                <p className="text-[12px] text-muted leading-snug">
                  Check <code className="font-mono-math text-ink">∀ n : ℕ, double n ≡ n + n</code> and path algebra in &lt;300ms with 0 axioms.
                </p>
              </div>
              <div className="mt-3 flex items-center gap-1 text-[11px] font-semibold text-proved">
                <span>Open Math Proofs</span>
                <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => onStartLesson('rust-dialect')}
              className="group flex flex-col justify-between text-left border border-line bg-canvas p-3.5 hover:border-ink transition-colors cursor-pointer"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <BookOpen className="h-4 w-4 text-ink" strokeWidth={1.75} />
                  <span className="border border-line px-1.5 py-0.5 text-[10px] font-mono-math uppercase text-muted">
                    7 Lessons
                  </span>
                </div>
                <div className="text-[13px] font-semibold text-ink">
                  10-Minute Guided Tour
                </div>
                <p className="text-[12px] text-muted leading-snug">
                  Learn Rust-dialect safety, <code className="font-mono-math text-ink">#[total]</code> contracts, separation logic, and ASM elimination.
                </p>
              </div>
              <div className="mt-3 flex items-center gap-1 text-[11px] font-semibold text-ink">
                <span>Start Lesson 1</span>
                <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
              </div>
            </button>
          </div>

          {/* Compact 3-Step Pipeline */}
          <div className="border border-line bg-canvas px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-math">
            <span className="text-ink">
              <span className="text-accent font-semibold">01</span> Rattle / AnTT Source
            </span>
            <ArrowRight className="h-3 w-3 text-muted hidden sm:block" />
            <span className="text-ink">
              <span className="text-proved font-semibold">02</span> Machine-Checked Proof (0 Axioms)
            </span>
            <ArrowRight className="h-3 w-3 text-muted hidden sm:block" />
            <span className="text-ink">
              <span className="text-muted font-semibold">03</span> Native x86-64 O3
            </span>
          </div>

          {/* Honest Research Preview Note */}
          <div className="flex items-center gap-2 text-[11.5px] text-muted">
            <AlertTriangle
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: 'var(--verdict-warning)' }}
              strokeWidth={1.75}
            />
            <span>
              Independent community sandbox running unaudited{' '}
              <code className="font-mono-math text-ink">anthropics/rattle</code> (<code className="font-mono-math">3237c14</code>) inside ephemeral <code className="font-mono-math">nsjail</code> isolation.
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-line bg-canvas px-5 py-3">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <ShieldCheck className="h-3.5 w-3.5 text-proved" strokeWidth={2} />
            <span>Cached presets load in &lt;50ms</span>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="flex h-8 items-center gap-1.5 bg-accent px-4 text-[12px] font-semibold text-accent-ink hover:opacity-90 transition-opacity cursor-pointer"
          >
            <span>Explore Workbench</span>
          </button>
        </div>
      </div>
    </div>
  );
};
