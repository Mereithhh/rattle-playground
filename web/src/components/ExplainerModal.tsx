import React, { useEffect } from 'react';
import { X, ArrowRight, ShieldCheck, Gamepad2, BookOpen, AlertTriangle } from 'lucide-react';

interface ExplainerModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToDemo: (slug: string) => void;
  onJumpToLesson: (slug: string) => void;
}

export const ExplainerModal: React.FC<ExplainerModalProps> = ({
  open,
  onClose,
  onJumpToDemo,
  onJumpToLesson,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="explainer-title"
    >
      <div
        className="popover-surface flex flex-col w-full max-w-2xl max-h-[88vh] overflow-hidden bg-surface"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between border-b border-line px-5 py-3">
          <div>
            <h2 id="explainer-title" className="text-[16px] font-semibold text-ink">
              What is Rattle? (30-Second Guide)
            </h2>
            <p className="text-[12px] text-muted mt-0.5">
              Zero-setup browser workbench for formal verification
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close guide"
            className="flex h-7 w-7 items-center justify-center border border-line text-muted hover:bg-surface-elevated hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3.5 text-[13.5px] leading-relaxed text-ink">
          <p className="text-muted">
            <strong className="text-ink font-semibold">Rattle</strong> is a Rust-like systems
            language whose compiler emits <strong className="text-ink font-semibold">machine-checked proofs</strong> in{' '}
            <strong className="text-ink font-semibold">AnTT</strong> (a cubical dependent type
            theory) before emitting native x86-64 machine code. Unlike running unit tests, a
            proof covers every possible input simultaneously.
          </p>

          {/* 1px Hairline Pipeline Diagram */}
          <div className="border border-line bg-canvas p-4">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-3">
              Verification pipeline
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-stretch">
              <div className="border border-line bg-surface p-3">
                <div className="text-[11px] font-mono-math text-accent mb-1">01 · SOURCE</div>
                <div className="text-[13px] font-semibold text-ink">Rattle (.rt)</div>
                <div className="text-[12px] text-muted mt-1">
                  Rust syntax with optional <code className="font-mono-math text-ink">requires</code> /{' '}
                  <code className="font-mono-math text-ink">ensures</code> contracts.
                </div>
              </div>
              <div className="border border-line bg-surface p-3 relative">
                <div className="hidden sm:flex absolute -left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 items-center justify-center bg-canvas text-muted">
                  <ArrowRight className="h-3 w-3" />
                </div>
                <div className="text-[11px] font-mono-math text-proved mb-1">02 · PROOF</div>
                <div className="text-[13px] font-semibold text-ink">AnTT Checker</div>
                <div className="text-[12px] text-muted mt-1">
                  Contracts → Typing → Theorem → Verdict. Rejects bugs before codegen.
                </div>
              </div>
              <div className="border border-line bg-surface p-3 relative">
                <div className="hidden sm:flex absolute -left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 items-center justify-center bg-canvas text-muted">
                  <ArrowRight className="h-3 w-3" />
                </div>
                <div className="text-[11px] font-mono-math text-ink mb-1">03 · NATIVE</div>
                <div className="text-[13px] font-semibold text-ink">x86-64 O3 Binary</div>
                <div className="text-[12px] text-muted mt-1">
                  Proven bounds checks are eliminated directly from machine code.
                </div>
              </div>
            </div>
          </div>

          {/* Comparison vs Rust */}
          <div className="border border-line divide-y divide-line">
            <div className="grid grid-cols-3 bg-surface-elevated px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
              <span>Property</span>
              <span>Rust</span>
              <span>Rattle</span>
            </div>
            {[
              ['Memory safety', 'Borrow checker', 'Automatic AnTT proof'],
              ['Bounds checks', 'Runtime panic branch', 'Statically eliminated'],
              ['unsafe blocks', 'Trusted by compiler', 'Verified via separation logic'],
              ['Local setup', 'rustup (~30s)', 'Linux AVX2 + 32 GiB RAM (4–6h)'],
            ].map(([prop, rust, rattle]) => (
              <div key={prop} className="grid grid-cols-3 px-3 py-2 text-[12px]">
                <span className="text-muted">{prop}</span>
                <span className="text-ink">{rust}</span>
                <span className="text-ink font-semibold">{rattle}</span>
              </div>
            ))}
          </div>

          {/* Honest Caveats */}
          <div
            className="flex gap-2.5 border p-2.5 text-[12px] leading-snug"
            style={{
              borderColor: 'var(--verdict-warning)',
              backgroundColor: 'var(--verdict-warning-soft)',
            }}
          >
            <AlertTriangle
              className="h-4 w-4 shrink-0 mt-0.5"
              style={{ color: 'var(--verdict-warning)' }}
              strokeWidth={1.75}
            />
            <div className="space-y-1 text-ink">
              <p>
                <strong className="font-semibold">Unaudited research preview.</strong> Upstream{' '}
                <code className="font-mono-math">anthropics/rattle</code> is unmaintained and not
                security audited. Every job here runs in an ephemeral isolated sandbox with strict
                CPU, memory, syscall, and network limits.
              </p>
              <p className="text-muted">
                Independent community project (Apache 2.0), not affiliated with Anthropic.
              </p>
            </div>
          </div>
        </div>

        {/* Pinned Footer Actions */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-line bg-canvas px-5 py-3">
          <div className="flex items-center gap-2 text-[12px] text-muted">
            <ShieldCheck className="h-4 w-4 text-proved" strokeWidth={1.75} />
            <span>Cached presets run in &lt;50ms.</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onJumpToLesson('rust-dialect');
              }}
              className="flex h-8 items-center gap-1.5 border border-line bg-surface-elevated px-3 text-[12px] font-semibold text-ink hover:border-accent cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Start Lesson 1</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onJumpToDemo('rattle-jump');
              }}
              className="flex h-8 items-center gap-1.5 bg-accent px-3 text-[12px] font-semibold text-accent-ink hover:opacity-90 cursor-pointer"
            >
              <Gamepad2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Open Rattle Jump</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
