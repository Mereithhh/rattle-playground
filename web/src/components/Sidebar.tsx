import React from 'react';
import {
  Gamepad2,
  Sparkles,
  Grid3x3,
  Rocket,
  Cpu,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  AlertTriangle,
  ShieldCheck,
  Zap,
  Sigma,
} from 'lucide-react';
import type { Demo, Lesson } from '../types';
import { LATEX_SYMBOLS } from '../monaco/rattleLang';

export type SidebarTab = 'demos' | 'tour' | 'cheatsheet';

interface SidebarProps {
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  demos: Demo[];
  lessons: Lesson[];
  activeDemoSlug: string | null;
  activeLessonSlug: string | null;
  onSelectDemo: (slug: string) => void;
  onSelectLesson: (slug: string) => void;
  onApplyBreakIt: (lesson: Lesson) => void;
  onApplyDemoBreakIt?: (demo: Demo) => void;
  onResetCurrent: () => void;
  isDirty: boolean;
}

const renderInlineMd = (text: string): React.ReactNode[] => {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="font-mono-math text-[11.5px] px-1 py-0.5 bg-canvas border border-line text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
};

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onTabChange,
  demos,
  lessons,
  activeDemoSlug,
  activeLessonSlug,
  onSelectDemo,
  onSelectLesson,
  onApplyBreakIt,
  onApplyDemoBreakIt,
  onResetCurrent,
  isDirty,
}) => {
  const currentLessonIdx = lessons.findIndex((l) => l.slug === activeLessonSlug);
  const activeLesson =
    currentLessonIdx >= 0 ? lessons[currentLessonIdx] : lessons[0] ?? null;

  return (
    <aside className="flex h-full flex-col bg-surface border-r border-line overflow-hidden">
      {/* Sidebar Tab Strip */}
      <div
        role="tablist"
        aria-label="Workspace navigation"
        className="flex shrink-0 border-b border-line bg-canvas"
      >
        {(
          [
            { id: 'demos', label: 'Play & Demos' },
            { id: 'tour', label: '10-Min Tour' },
            { id: 'cheatsheet', label: 'Cheat Sheet' },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onTabChange(tab.id)}
              className={`relative flex-1 px-2 py-2.5 text-[12px] leading-none transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-surface text-ink font-semibold'
                  : 'text-muted hover:text-ink hover:bg-surface-elevated/50'
              }`}
            >
              {tab.label}
              {active && (
                <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-accent" />
              )}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {activeTab === 'demos' && (
          <div className="divide-y divide-line">
            <div className="px-3.5 py-2.5 bg-canvas/50">
              <p className="text-[12px] text-muted leading-snug">
                Interactive verified mini-games, graphics, and AnTT proofs. Click any
                entry to load and run.
              </p>
            </div>
            {demos.map((demo) => {
              const selected = activeDemoSlug === demo.slug;
              return (
                <div
                  key={demo.slug}
                  className={`border-l-2 transition-colors ${
                    selected
                      ? 'bg-surface-elevated border-l-accent'
                      : 'border-l-transparent hover:bg-surface-elevated/50'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectDemo(demo.slug)}
                    className="w-full text-left px-3.5 py-3 cursor-pointer"
                  >
                    <div className="flex items-start gap-2.5">
                      <DemoIcon demo={demo} active={selected} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-[13px] truncate ${
                              selected ? 'text-ink font-semibold' : 'text-ink'
                            }`}
                          >
                            {demo.title}
                          </span>
                          <span
                            className={`shrink-0 border px-1.5 py-0.5 text-[10px] uppercase tracking-wider font-mono-math ${
                              demo.category === 'proof'
                                ? 'border-proved/50 text-proved'
                                : 'border-line text-muted'
                            }`}
                          >
                            {demo.category === 'proof' ? 'AnTT' : demo.category}
                          </span>
                        </div>
                        <p className="text-[12px] text-muted mt-1 leading-snug line-clamp-2">
                          {demo.tagline}
                        </p>
                        {demo.playable && (
                          <div className="mt-1.5 flex items-center gap-1 text-[11px] text-accent font-semibold">
                            <Zap className="h-3 w-3" strokeWidth={2} />
                            <span>Playable live</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </button>

                  {selected && (demo.description || demo.break_it_patch) && (
                    <div className="px-3.5 pb-3 pt-0.5 space-y-2 border-t border-line/60 bg-canvas/40">
                      {demo.description && (
                        <p className="text-[11.5px] text-muted leading-relaxed pt-2 whitespace-pre-line">
                          {renderInlineMd(demo.description)}
                        </p>
                      )}
                      {demo.break_it_patch && onApplyDemoBreakIt && (
                        <div className="space-y-1.5">
                          {demo.break_it_prompt && (
                            <p className="text-[11px] text-ink/85 leading-snug">
                              <span
                                className="font-semibold uppercase tracking-wider text-[10px] mr-1.5"
                                style={{ color: 'var(--verdict-warning)' }}
                              >
                                Break It:
                              </span>
                              {renderInlineMd(demo.break_it_prompt)}
                            </p>
                          )}
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onApplyDemoBreakIt(demo)}
                              className="flex h-6 items-center gap-1 border border-warning bg-surface px-2 text-[11px] font-semibold text-ink hover:bg-surface-elevated cursor-pointer"
                            >
                              <Zap
                                className="h-3 w-3"
                                style={{ color: 'var(--verdict-warning)' }}
                              />
                              <span>{demo.break_it_patch.label || 'Try Break It'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={onResetCurrent}
                              className={`flex h-6 items-center gap-1 border border-line bg-surface px-2 text-[11px] text-muted hover:text-ink hover:bg-surface-elevated cursor-pointer ${
                                isDirty ? 'text-ink border-muted' : ''
                              }`}
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Reset</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {activeTab === 'tour' && activeLesson && (
          <div className="flex flex-col h-full">
            {/* Lesson Picker Strip */}
            <div className="shrink-0 border-b border-line bg-canvas/50 px-3 py-2">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] uppercase tracking-wider text-muted font-semibold tabular-nums">
                  Lesson {activeLesson.order} of {lessons.length}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={currentLessonIdx <= 0}
                    onClick={() => {
                      if (currentLessonIdx > 0) {
                        onSelectLesson(lessons[currentLessonIdx - 1].slug);
                      }
                    }}
                    title="Previous lesson"
                    aria-label="Previous lesson"
                    className="flex h-6 w-6 items-center justify-center border border-line bg-surface text-ink disabled:opacity-35 hover:bg-surface-elevated cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={
                      currentLessonIdx < 0 || currentLessonIdx >= lessons.length - 1
                    }
                    onClick={() => {
                      if (currentLessonIdx < lessons.length - 1) {
                        onSelectLesson(lessons[currentLessonIdx + 1].slug);
                      }
                    }}
                    title="Next lesson"
                    aria-label="Next lesson"
                    className="flex h-6 w-6 items-center justify-center border border-line bg-surface text-ink disabled:opacity-35 hover:bg-surface-elevated cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-7 gap-1">
                {lessons.map((lesson) => {
                  const selected = lesson.slug === activeLesson.slug;
                  return (
                    <button
                      key={lesson.slug}
                      type="button"
                      onClick={() => onSelectLesson(lesson.slug)}
                      title={`${lesson.order}. ${lesson.title}`}
                      className={`h-6 text-[11px] font-mono-math tabular-nums border transition-colors cursor-pointer ${
                        selected
                          ? 'border-accent bg-accent text-accent-ink font-semibold'
                          : 'border-line bg-surface text-muted hover:text-ink hover:bg-surface-elevated'
                      }`}
                    >
                      {lesson.order}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Lesson Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <div>
                <div className="text-[11px] font-mono-math text-muted uppercase tracking-wider mb-1">
                  {activeLesson.concept}
                </div>
                <h2 className="text-[16px] font-semibold text-ink leading-snug">
                  {activeLesson.title}
                </h2>
              </div>

              <div className="prose-tour text-[13px] text-ink/90 whitespace-pre-line">
                {renderInlineMd(activeLesson.prompt)}
              </div>

              {/* What this proves */}
              <div className="border border-line bg-canvas p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-proved">
                  <ShieldCheck className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>What this proves</span>
                </div>
                <p className="text-[12px] text-muted leading-relaxed">
                  {activeLesson.what_this_proves}
                </p>
              </div>

              {/* Amber-hairline Break It Challenge */}
              <div
                className="border p-3 space-y-2.5"
                style={{
                  borderColor: 'var(--verdict-warning)',
                  backgroundColor: 'var(--verdict-warning-soft)',
                }}
              >
                <div
                  className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--verdict-warning)' }}
                >
                  <AlertTriangle className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>Break It Challenge</span>
                </div>
                <p className="text-[12px] text-ink leading-relaxed">
                  {renderInlineMd(activeLesson.break_it_prompt)}
                </p>
                <div className="flex items-center gap-2 pt-0.5">
                  {activeLesson.break_it_patch && (
                    <button
                      type="button"
                      onClick={() => onApplyBreakIt(activeLesson)}
                      className="flex h-7 items-center gap-1.5 border border-warning bg-surface px-2.5 text-[12px] font-semibold text-ink hover:bg-surface-elevated cursor-pointer"
                    >
                      <Zap
                        className="h-3 w-3"
                        style={{ color: 'var(--verdict-warning)' }}
                      />
                      <span>
                        {activeLesson.break_it_patch.label || 'Try Break It'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onResetCurrent}
                    className={`flex h-7 items-center gap-1.5 border border-line bg-surface px-2.5 text-[12px] text-muted hover:text-ink hover:bg-surface-elevated cursor-pointer ${
                      isDirty ? 'text-ink border-muted' : ''
                    }`}
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Footer Prev/Next */}
            <div className="shrink-0 flex items-center justify-between border-t border-line bg-canvas px-3 py-2">
              <button
                type="button"
                disabled={currentLessonIdx <= 0}
                onClick={() => {
                  if (currentLessonIdx > 0) {
                    onSelectLesson(lessons[currentLessonIdx - 1].slug);
                  }
                }}
                className="flex items-center gap-1 text-[12px] text-muted hover:text-ink disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                disabled={
                  currentLessonIdx < 0 || currentLessonIdx >= lessons.length - 1
                }
                onClick={() => {
                  if (currentLessonIdx < lessons.length - 1) {
                    onSelectLesson(lessons[currentLessonIdx + 1].slug);
                  }
                }}
                className="flex items-center gap-1 text-[12px] font-semibold text-accent hover:opacity-85 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
              >
                <span>Next lesson</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {activeTab === 'cheatsheet' && (
          <div className="p-3.5 space-y-4">
            <section>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-2">
                Rattle Contracts
              </h3>
              <div className="border border-line divide-y divide-line text-[12px]">
                {[
                  ['#![dialect(Rust)]', 'Automatic memory-safety proofs for Rust syntax'],
                  ['#[total]', 'Function terminates on every valid input'],
                  ['#[never_panics]', 'Proves absence of panics / div-by-zero / OOB'],
                  ['#[unconfined]', 'Permits host IO (reported in verdict)'],
                  ['requires { P }', 'Precondition callers must prove'],
                  ['ensures { Q }', 'Postcondition verified on return'],
                  ['.old / .new', 'Pre- and post-state of &mut arguments'],
                  ['ghost { ... }', 'Proof-only code erased at O3 codegen'],
                ].map(([syntax, desc]) => (
                  <div key={syntax} className="px-2.5 py-2 space-y-0.5">
                    <code className="font-mono-math text-[12px] text-accent">
                      {syntax}
                    </code>
                    <div className="text-[11px] text-muted">{desc}</div>
                  </div>
                ))}
              </div>
            </section>

            <section>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-2">
                AnTT Unicode Shortcuts
              </h3>
              <p className="text-[11px] text-muted mb-2">
                Type the backslash trigger inside the editor and accept autocomplete.
              </p>
              <div className="border border-line divide-y divide-line">
                {LATEX_SYMBOLS.slice(0, 16).map((item) => (
                  <div
                    key={item.trigger}
                    className="flex items-center justify-between px-2.5 py-1.5 text-[12px]"
                  >
                    <code className="font-mono-math text-muted">{item.trigger}</code>
                    <span className="font-mono-math text-[14px] text-ink">
                      {item.symbol}
                    </span>
                    <span className="text-[11px] text-muted truncate max-w-[115px] text-right">
                      {item.label.split(' / ')[0]}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-2">
                Keyboard Shortcuts
              </h3>
              <div className="border border-line divide-y divide-line text-[12px]">
                {[
                  ['⌘/Ctrl + Enter', 'Run in current mode'],
                  ['⌘/Ctrl + Shift + Enter', 'Force Prove & Run'],
                  ['Arrows / WASD / Space', 'Play live mini-game'],
                ].map(([keys, desc]) => (
                  <div key={keys} className="flex items-center justify-between px-2.5 py-1.5 gap-2">
                    <kbd className="font-mono-math text-[11px] text-ink border border-line bg-canvas px-1.5 py-0.5">
                      {keys}
                    </kbd>
                    <span className="text-[11px] text-muted text-right">{desc}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </aside>
  );
};

const DemoIcon: React.FC<{ demo: Demo; active: boolean }> = ({ demo, active }) => {
  const cls = `h-4 w-4 shrink-0 mt-0.5 ${active ? 'text-accent' : 'text-muted'}`;
  switch (demo.visual_hint) {
    case 'platformer':
      return <Gamepad2 className={cls} strokeWidth={1.75} />;
    case 'ppm':
      return <Sparkles className={cls} strokeWidth={1.75} />;
    case 'life':
      return <Grid3x3 className={cls} strokeWidth={1.75} />;
    case 'lander':
      return <Rocket className={cls} strokeWidth={1.75} />;
    default:
      return demo.category === 'proof' ? (
        <Sigma className={`h-4 w-4 shrink-0 mt-0.5 ${active ? 'text-proved' : 'text-proved/80'}`} strokeWidth={2} />
      ) : (
        <Cpu className={cls} strokeWidth={1.75} />
      );
  }
};
