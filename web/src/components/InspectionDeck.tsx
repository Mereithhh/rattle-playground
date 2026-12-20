import React, { useState } from 'react';
import {
  Copy,
  Check,
  ShieldCheck,
  ShieldAlert,
  ShieldOff,
  AlertTriangle,
  AlertCircle,
  Info,
  Loader2,
  Terminal,
} from 'lucide-react';
import type {
  Diagnostic,
  ExecutionMode,
  ExecutionResult,
  FileMap,
  StageEvent,
  ThemeMode,
} from '../types';
import { VisualCanvas } from './VisualCanvas';

export type DeckTab = 'visual' | 'output' | 'proof' | 'asm' | 'diagnostics';

interface InspectionDeckProps {
  activeTab: DeckTab;
  onTabChange: (tab: DeckTab) => void;
  result: ExecutionResult | null;
  running: boolean;
  stageEvent: StageEvent | null;
  error: { message: string; recovery?: string } | null;
  theme: ThemeMode;
  onJumpToDiagnostic: (diag: Diagnostic) => void;
  apiOffline?: boolean;
  onPrepareLivePlay?: () => Promise<string | null>;
  files: FileMap;
  mode: ExecutionMode;
}

export const InspectionDeck: React.FC<InspectionDeckProps> = ({
  activeTab,
  onTabChange,
  result,
  running,
  stageEvent,
  error,
  theme,
  onJumpToDiagnostic,
  apiOffline,
  onPrepareLivePlay,
  files,
  mode,
}) => {
  const [asmCopied, setAsmCopied] = useState(false);

  const hasVisual = Boolean(result?.visual);
  const diagCount = result?.diagnostics?.length ?? 0;

  const tabs: { id: DeckTab; label: string; badge?: string | number; hidden?: boolean }[] = [
    { id: 'visual', label: 'Visual / Play', hidden: !hasVisual && activeTab !== 'visual' },
    { id: 'output', label: 'Output' },
    { id: 'proof', label: 'Proof & Axioms' },
    { id: 'asm', label: 'x86-64 ASM' },
    { id: 'diagnostics', label: 'Diagnostics', badge: diagCount > 0 ? diagCount : undefined },
  ];

  const handleCopyAsm = async () => {
    if (!result?.assembly || !navigator.clipboard) return;
    await navigator.clipboard.writeText(result.assembly).catch(() => {});
    setAsmCopied(true);
    setTimeout(() => setAsmCopied(false), 1600);
  };

  return (
    <section className="flex h-full flex-col bg-surface border-l border-line overflow-hidden">
      {/* Tab Bar */}
      <div
        role="tablist"
        aria-label="Inspection deck"
        className="flex h-9 shrink-0 items-center border-b border-line bg-canvas overflow-x-auto"
      >
        {tabs
          .filter((t) => !t.hidden)
          .map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(tab.id)}
                className={`relative flex h-full shrink-0 items-center gap-1.5 px-2.5 sm:px-3 text-[12px] whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-surface text-ink font-semibold'
                    : 'text-muted hover:text-ink hover:bg-surface-elevated/50'
                }`}
              >
                <span>{tab.label}</span>
                {tab.badge !== undefined && (
                  <span
                    className="inline-flex h-4 min-w-4 items-center justify-center px-1 text-[10px] font-semibold font-mono-math tabular-nums"
                    style={{
                      backgroundColor: 'var(--verdict-failed-soft)',
                      color: 'var(--verdict-failed)',
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-accent" />
                )}
              </button>
            );
          })}
      </div>

      {/* Offline Preview Notice */}
      {apiOffline && (
        <div
          className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[11px]"
          style={{
            borderColor: 'var(--verdict-warning)',
            backgroundColor: 'var(--verdict-warning-soft)',
            color: 'var(--ink)',
          }}
        >
          <AlertTriangle
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: 'var(--verdict-warning)' }}
          />
          <span>
            Offline preview mode — backend API unreachable. Showing cached local demo
            frames.
          </span>
        </div>
      )}

      {/* Unproved Mode Banner */}
      {result?.status === 'unproved_ok' && (
        <div
          className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider"
          style={{
            borderColor: 'var(--verdict-warning)',
            backgroundColor: 'var(--verdict-warning-soft)',
            color: 'var(--verdict-warning)',
          }}
        >
          <ShieldOff className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
          <span>UNPROVED BUILD — NO SAFETY GUARANTEES</span>
        </div>
      )}

      {/* Deck Body */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {running && !result?.visual && activeTab !== 'proof' ? (
          <RunningPlaceholder stageEvent={stageEvent} />
        ) : error ? (
          <ErrorState message={error.message} recovery={error.recovery} />
        ) : !result ? (
          <EmptyState />
        ) : activeTab === 'visual' ? (
          result.visual ? (
            <VisualCanvas
              visual={result.visual}
              result={result}
              theme={theme}
              apiOffline={apiOffline}
              onPrepareLivePlay={onPrepareLivePlay}
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center text-[13px] text-muted">
              This program produced no visual canvas output. Switch to the Output tab.
            </div>
          )
        ) : activeTab === 'output' ? (
          <OutputPane result={result} />
        ) : activeTab === 'proof' ? (
          <ProofPane result={result} files={files} mode={mode} />
        ) : activeTab === 'asm' ? (
          <AsmPane
            assembly={result.assembly}
            copied={asmCopied}
            onCopy={handleCopyAsm}
          />
        ) : (
          <DiagnosticsPane
            diagnostics={result.diagnostics}
            onJump={onJumpToDiagnostic}
          />
        )}
      </div>
    </section>
  );
};

const RunningPlaceholder: React.FC<{ stageEvent: StageEvent | null }> = ({ stageEvent }) => (
  <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
    <Loader2 className="h-5 w-5 animate-spin text-accent" strokeWidth={2} />
    <div className="space-y-1">
      <div className="text-[13px] font-semibold text-ink capitalize">
        {stageEvent?.stage === 'queued'
          ? `Queued${stageEvent.queue_position ? ` (position ${stageEvent.queue_position})` : ''}`
          : stageEvent?.stage
            ? `Running stage: ${stageEvent.stage}`
            : 'Submitting to sandbox...'}
      </div>
      {stageEvent?.elapsed_ms !== undefined && stageEvent.elapsed_ms > 0 && (
        <div className="text-[12px] font-mono-math text-muted tabular-nums">
          {(stageEvent.elapsed_ms / 1000).toFixed(1)}s elapsed
        </div>
      )}
    </div>
  </div>
);

const ErrorState: React.FC<{ message: string; recovery?: string }> = ({
  message,
  recovery,
}) => (
  <div className="p-5 space-y-3">
    <div
      className="flex items-start gap-2.5 border p-3.5 text-[13px]"
      style={{
        borderColor: 'var(--verdict-failed)',
        backgroundColor: 'var(--verdict-failed-soft)',
      }}
    >
      <AlertCircle
        className="h-4 w-4 shrink-0 mt-0.5"
        style={{ color: 'var(--verdict-failed)' }}
      />
      <div className="space-y-1.5">
        <div className="font-semibold text-ink">{message}</div>
        {recovery && <div className="text-[12px] text-muted">{recovery}</div>}
      </div>
    </div>
  </div>
);

const EmptyState: React.FC = () => (
  <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
    <Terminal className="h-5 w-5 text-muted" strokeWidth={1.75} />
    <p className="text-[13px] text-muted">
      Click <strong className="text-ink font-semibold">Prove & Run</strong> to verify
      and execute.
    </p>
  </div>
);

const OutputPane: React.FC<{ result: ExecutionResult }> = ({ result }) => {
  const hasStdout = result.stdout && result.stdout.length > 0;
  const hasStderr = result.stderr && result.stderr.length > 0;
  const stderrIsNotesOnly =
    hasStderr &&
    (result.status === 'proved' || result.status === 'unproved_ok') &&
    result.stderr
      .split(/\r?\n/)
      .every((l) => {
        const t = l.trim();
        return t === '' || t.startsWith('note:') || t.startsWith('warning:');
      });

  return (
    <div className="h-full overflow-y-auto bg-canvas p-3.5 space-y-3 font-mono-math text-[13px]">
      <div className="flex items-center justify-between border-b border-line pb-2 text-[11px] font-sans text-muted tabular-nums">
        <span>Exit code: {result.exit_code}</span>
        <span>
          Commit: <code className="font-mono-math">{result.rattle_commit || 'local'}</code>
        </span>
      </div>

      {hasStdout && (
        <div>
          <div className="text-[10px] font-sans font-semibold uppercase tracking-wider text-muted mb-1">
            stdout
          </div>
          <pre className="whitespace-pre-wrap break-words text-ink leading-relaxed m-0">
            {result.stdout}
          </pre>
        </div>
      )}

      {!hasStdout && result.status === 'proved' && result.exit_code > 0 && (
        <div className="font-sans text-[12px] text-proved">
          Verified program returned exit code{' '}
          <code className="font-mono-math font-semibold">{result.exit_code}</code>.
        </div>
      )}

      {hasStderr && (
        <div>
          <div
            className={`text-[10px] font-sans font-semibold uppercase tracking-wider mb-1 ${
              stderrIsNotesOnly ? 'text-muted' : 'text-failed'
            }`}
          >
            {stderrIsNotesOnly ? 'compiler notes' : 'stderr'}
          </div>
          <pre
            className={`whitespace-pre-wrap break-words leading-relaxed m-0 ${
              stderrIsNotesOnly ? 'text-muted text-[12px]' : 'text-failed'
            }`}
          >
            {result.stderr}
          </pre>
        </div>
      )}

      {!hasStdout && !hasStderr && result.exit_code === 0 && (
        <div className="font-sans text-[12px] text-muted">
          No terminal output emitted.
        </div>
      )}
    </div>
  );
};

interface SymbolicObligation {
  file: string;
  kind: 'theorem' | 'hit' | 'spec' | 'contract';
  signature: string;
}

function extractSymbolicObligations(files: FileMap): SymbolicObligation[] {
  const items: SymbolicObligation[] = [];
  const entries = Object.entries(files);

  for (const [file, content] of entries) {
    const lines = content.split(/\r?\n/);

    if (file.endsWith('.antt')) {
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('--') || line.startsWith('from ') || line.startsWith('use ') || line.startsWith('infix')) {
          continue;
        }
        // HIT / data definitions
        if (line.startsWith('data ') || line.startsWith('pub data ')) {
          items.push({ file, kind: 'hit', signature: line.replace(/\s+where$/, '') });
          continue;
        }
        // Path constructors inside data blocks containing ≡
        if (raw.startsWith('  ') && line.includes(' : ') && line.includes('≡')) {
          items.push({ file, kind: 'hit', signature: line });
          continue;
        }
        // abbrev specs
        if (line.startsWith('abbrev ')) {
          items.push({ file, kind: 'spec', signature: line.replace(/^abbrev\s+(pub\s+)?/, '') });
          continue;
        }
        // Top-level typed theorem / function signatures (column 0, not indented)
        if (
          !raw.startsWith(' ') &&
          !raw.startsWith('\t') &&
          /^[a-zA-Z_][a-zA-Z0-9_']*\s*:\s*/.test(line) &&
          !line.includes(' = ')
        ) {
          items.push({ file, kind: 'theorem', signature: line });
        }
      }
    } else if (file.endsWith('.rt')) {
      let pendingTag = false;
      let currentFn = '';
      for (const raw of lines) {
        const line = raw.trim();
        if (line.startsWith('#[total]') || line.startsWith('#[never_panics]')) {
          pendingTag = true;
          continue;
        }
        const fnMatch = line.match(/^(?:pub\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
        if (fnMatch) {
          currentFn = fnMatch[1];
          if (pendingTag) {
            items.push({
              file,
              kind: 'contract',
              signature: `#[total] fn ${currentFn}(...)`,
            });
            pendingTag = false;
          }
          continue;
        }
        if (line.startsWith('requires ') || line.startsWith('ensures ')) {
          const prefix = currentFn ? `${currentFn}: ` : '';
          items.push({ file, kind: 'contract', signature: `${prefix}${line}` });
        }
      }
    }
  }

  return items;
}

const ProofPane: React.FC<{
  result: ExecutionResult;
  files: FileMap;
  mode: ExecutionMode;
}> = ({ result, files, mode }) => {
  const { verdict } = result;
  const axioms = verdict?.axioms ?? [];
  const stages = Object.entries(verdict?.stages_ms ?? {}) as [string, number][];
  const totalMs = stages.reduce((acc, [k, v]) => (k === 'total' ? v : acc + (v || 0)), 0);
  const obligations = extractSymbolicObligations(files);
  const admissionLine =
    mode === 'antt_check' && result.stdout
      ? result.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.includes('admitted') || l.includes('theorem check passed'))
      : undefined;

  const badgeLabel =
    result.status === 'proved'
      ? 'PROVED'
      : result.status === 'unproved_ok'
        ? 'UNPROVED'
        : 'FAILED';
  const badgeColor =
    result.status === 'proved'
      ? 'var(--verdict-proved)'
      : result.status === 'unproved_ok'
        ? 'var(--verdict-warning)'
        : 'var(--verdict-failed)';
  const badgeBg =
    result.status === 'proved'
      ? 'var(--verdict-proved-soft)'
      : result.status === 'unproved_ok'
        ? 'var(--verdict-warning-soft)'
        : 'var(--verdict-failed-soft)';

  return (
    <div className="h-full overflow-y-auto p-4 space-y-4">
      {/* Verdict Card */}
      <div
        className="border p-3.5"
        style={{
          borderColor: badgeColor,
          backgroundColor: badgeBg,
        }}
      >
        <div className="flex items-center gap-2">
          {result.status === 'proved' ? (
            <ShieldCheck className="h-4 w-4 text-proved" strokeWidth={2} />
          ) : result.status === 'unproved_ok' ? (
            <ShieldOff className="h-4 w-4 text-warning" strokeWidth={2} />
          ) : (
            <ShieldAlert className="h-4 w-4 text-failed" strokeWidth={2} />
          )}
          <span className="text-[13px] font-semibold text-ink uppercase tracking-wide">
            {result.status === 'proved'
              ? 'Machine-Checked Proof Accepted'
              : result.status === 'unproved_ok'
                ? 'Unproved Fast Build'
                : result.status === 'proof_failed'
                  ? 'Proof Obligation Rejected'
                  : 'Execution Did Not Prove'}
          </span>
        </div>
        {admissionLine && (
          <p className="mt-1.5 text-[12px] font-mono-math text-ink/90 leading-relaxed">
            {admissionLine}
          </p>
        )}
        {verdict?.summary && !admissionLine && (
          <p className="mt-1.5 text-[12px] text-ink/85 leading-relaxed">
            {verdict.summary}
          </p>
        )}
      </div>

      {/* Symbolic Propositions & Theorems */}
      {obligations.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Symbolic Propositions &amp; Theorems
            </h3>
            <span className="text-[11px] font-mono-math text-muted tabular-nums">
              {obligations.length} extracted
            </span>
          </div>
          <div className="border border-line divide-y divide-line">
            {obligations.map((item, i) => (
              <div
                key={`${item.file}-${i}`}
                className="flex flex-col gap-1 px-3 py-2 bg-canvas/50"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono-math uppercase tracking-wider text-muted">
                    <span>{item.file}</span>
                    <span>·</span>
                    <span>{item.kind}</span>
                  </div>
                  <span
                    className="shrink-0 border px-1.5 py-0.5 text-[9.5px] font-mono-math font-semibold uppercase tracking-wider"
                    style={{
                      color: badgeColor,
                      borderColor: badgeColor,
                      backgroundColor: badgeBg,
                    }}
                  >
                    {badgeLabel}
                  </span>
                </div>
                <code className="font-mono-math text-[12px] text-ink break-words leading-snug">
                  {item.signature}
                </code>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Stage Timing Table */}
      <section>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Pipeline Stage Timings
          </h3>
          <span className="text-[11px] font-mono-math text-muted tabular-nums">
            Total {(totalMs / 1000).toFixed(2)}s
          </span>
        </div>
        <div className="border border-line divide-y divide-line">
          {stages.length > 0 ? (
            stages.map(([stage, ms]) => (
              <div
                key={stage}
                className="flex items-center justify-between px-3 py-2 text-[12px] font-mono-math tabular-nums"
              >
                <span className="text-ink capitalize">{stage}</span>
                <span className="text-muted">
                  {ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`}
                </span>
              </div>
            ))
          ) : (
            <div className="px-3 py-2 text-[12px] text-muted">
              No timing breakdown reported.
            </div>
          )}
        </div>
      </section>

      {/* Trusted Axioms & Permissions */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            verdict.axioms
          </h3>
          {verdict?.unconfined && (
            <span
              className="border px-1.5 py-0.5 text-[10px] font-mono-math font-semibold"
              style={{
                color: 'var(--verdict-warning)',
                borderColor: 'var(--verdict-warning)',
                backgroundColor: 'var(--verdict-warning-soft)',
              }}
            >
              #[unconfined] IO
            </span>
          )}
        </div>

        {axioms.length === 0 ? (
          <div className="border border-line bg-canvas px-3 py-2.5 text-[12px] text-proved font-mono-math">
            [] — 0 extra axioms assumed
          </div>
        ) : (
          <ul className="border border-line divide-y divide-line m-0 p-0 list-none">
            {axioms.map((ax, i) => (
              <li
                key={`${ax}-${i}`}
                className="px-3 py-2 text-[12px] font-mono-math text-ink"
              >
                {ax}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Honest Trust Boundary Disclosure */}
      <section className="border border-line bg-canvas p-3 space-y-1.5 text-[12px]">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          Trust Boundary
        </div>
        <p className="text-muted leading-relaxed">
          Rattle verifies logic, memory safety, and contract obligations against AnTT.
          Stack/heap exhaustion, compiler soundness, and hardware execution remain
          outside the proof boundary (see upstream <code className="font-mono-math">THREAT_MODEL.md</code>).
          This playground runs an independent, unaudited research preview inside
          isolated ephemeral sandboxes.
        </p>
      </section>
    </div>
  );
};

const AsmPane: React.FC<{
  assembly: string;
  copied: boolean;
  onCopy: () => void;
}> = ({ assembly, copied, onCopy }) => {
  const lines = assembly ? assembly.split(/\r?\n/) : [];

  return (
    <div className="flex h-full flex-col bg-canvas overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-3 py-1.5">
        <span className="text-[11px] font-mono-math text-muted uppercase tracking-wider">
          x86-64 O3 Disassembly ({lines.length} lines)
        </span>
        <button
          type="button"
          onClick={onCopy}
          disabled={!assembly}
          className="flex h-6 items-center gap-1 border border-line bg-surface-elevated px-2 text-[11px] text-ink hover:border-accent disabled:opacity-40 cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-proved" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <div className="flex-1 overflow-auto font-mono-math text-[12.5px] leading-6">
        {lines.length === 0 ? (
          <div className="p-4 font-sans text-[12px] text-muted">
            No assembly emitted for this run (e.g., pure AnTT check or failed compile).
          </div>
        ) : (
          <table className="w-full border-collapse">
            <tbody>
              {lines.map((line, i) => {
                const isLabel = /^[a-zA-Z0-9_.$@]+:/.test(line.trim()) || line.trim().endsWith(':');
                const isComment = line.trim().startsWith(';') || line.trim().startsWith('#');
                return (
                  <tr key={i} className="hover:bg-surface-elevated/50">
                    <td className="w-11 select-none px-2.5 text-right text-muted/70 tabular-nums align-top">
                      {i + 1}
                    </td>
                    <td
                      className={`pr-4 whitespace-pre ${
                        isLabel
                          ? 'text-accent font-semibold'
                          : isComment
                            ? 'text-muted italic'
                            : 'text-ink'
                      }`}
                    >
                      {line}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

const DiagnosticsPane: React.FC<{
  diagnostics: Diagnostic[];
  onJump: (d: Diagnostic) => void;
}> = ({ diagnostics, onJump }) => {
  if (diagnostics.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <ShieldCheck className="h-5 w-5 text-proved" strokeWidth={1.75} />
        <p className="text-[13px] text-muted">No compiler or proof diagnostics.</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto divide-y divide-line">
      {diagnostics.map((d, i) => (
        <button
          key={i}
          type="button"
          onClick={() => onJump(d)}
          className="w-full text-left px-3.5 py-3 hover:bg-surface-elevated/60 transition-colors cursor-pointer flex items-start gap-2.5"
        >
          {d.severity === 'warning' ? (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
          ) : d.severity === 'note' ? (
            <Info className="h-4 w-4 shrink-0 mt-0.5 text-muted" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-failed" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 text-[11px] font-mono-math text-muted tabular-nums">
              <span className="text-ink font-semibold">{d.file || 'src/main.rt'}</span>
              <span>
                :{d.line}:{d.col || 1}
              </span>
              {d.stage && (
                <span className="border border-line px-1 py-0.5 text-[10px] uppercase">
                  {d.stage}
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-ink leading-snug break-words">
              {d.message}
            </p>
          </div>
        </button>
      ))}
    </div>
  );
};
