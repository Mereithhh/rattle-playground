import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { BookOpen, Code2, Eye } from 'lucide-react';
import type {
  Demo,
  Diagnostic,
  Dialect,
  ExecutionMode,
  ExecutionResult,
  FileMap,
  Lesson,
  StageEvent,
  ThemeMode,
} from './types';
import {
  ApiError,
  executeCode,
  fetchLessons,
  fetchSnippet,
  preparePlaySession,
  shareSnippet,
} from './api';
import { buildFallbackResult, FALLBACK_PAYLOAD } from './data/fallbackContent';
import { TopBar } from './components/TopBar';
import { Sidebar, type SidebarTab } from './components/Sidebar';
import { CodeEditor } from './components/CodeEditor';
import { InspectionDeck, type DeckTab } from './components/InspectionDeck';
import { ExplainerModal } from './components/ExplainerModal';
import { WelcomeModal } from './components/WelcomeModal';

const THEME_STORAGE_KEY = 'rattle-playground-theme';
const WELCOMED_STORAGE_KEY = 'rattle-playground-welcomed';

function defaultFileFor(files: FileMap): string {
  if (files['src/main.rt'] !== undefined) return 'src/main.rt';
  if (files['main.antt'] !== undefined) return 'main.antt';
  return Object.keys(files)[0] || 'src/main.rt';
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

function parseRoute():
  | { kind: 'home' }
  | { kind: 'demo'; slug: string }
  | { kind: 'lesson'; slug: string }
  | { kind: 'share'; id: string } {
  const path = window.location.pathname;
  const demoMatch = path.match(/^\/demo\/([^/]+)\/?$/);
  if (demoMatch) return { kind: 'demo', slug: decodeURIComponent(demoMatch[1]) };
  const lessonMatch = path.match(/^\/lesson\/([^/]+)\/?$/);
  if (lessonMatch) return { kind: 'lesson', slug: decodeURIComponent(lessonMatch[1]) };
  const shareMatch = path.match(/^\/s\/([^/]+)\/?$/);
  if (shareMatch) return { kind: 'share', id: decodeURIComponent(shareMatch[1]) };
  return { kind: 'home' };
}

function pushPath(path: string) {
  if (window.location.pathname !== path) {
    window.history.pushState({}, '', path);
  }
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 900 : false,
  );
  const [mobilePane, setMobilePane] = useState<'sidebar' | 'editor' | 'deck'>('deck');

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('demos');
  const [deckTab, setDeckTab] = useState<DeckTab>('visual');
  const [explainerOpen, setExplainerOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(() => {
    try {
      return parseRoute().kind === 'home' && localStorage.getItem(WELCOMED_STORAGE_KEY) !== '1';
    } catch {
      return false;
    }
  });

  const [demos, setDemos] = useState<Demo[]>(FALLBACK_PAYLOAD.demos);
  const [lessons, setLessons] = useState<Lesson[]>(FALLBACK_PAYLOAD.lessons);
  const [apiOffline, setApiOffline] = useState(false);

  const [activeDemoSlug, setActiveDemoSlug] = useState<string | null>('rattle-jump');
  const [activeLessonSlug, setActiveLessonSlug] = useState<string | null>(null);

  const [mode, setMode] = useState<ExecutionMode>('prove_and_run');
  const [dialect, setDialect] = useState<Dialect>('rattle');
  const [files, setFiles] = useState<FileMap>(FALLBACK_PAYLOAD.demos[0].files);
  const [pristineFiles, setPristineFiles] = useState<FileMap>(FALLBACK_PAYLOAD.demos[0].files);
  const [activeFile, setActiveFile] = useState<string>(
    defaultFileFor(FALLBACK_PAYLOAD.demos[0].files),
  );

  const [running, setRunning] = useState(false);
  const [stageEvent, setStageEvent] = useState<StageEvent | null>(null);
  const [result, setResult] = useState<ExecutionResult | null>(null);
  const [execError, setExecError] = useState<{ message: string; recovery?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{
    file: string;
    line: number;
    col: number;
    nonce: number;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const initializedRef = useRef(false);

  // Sync theme to document root
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Track responsive breakpoint
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 900);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const runExecution = useCallback(
    async (opts?: {
      mode?: ExecutionMode;
      dialect?: Dialect;
      files?: FileMap;
      slugHint?: string | null;
      preferAsm?: boolean;
    }) => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      const execMode = opts?.mode ?? mode;
      const execDialect = opts?.dialect ?? dialect;
      const execFiles = opts?.files ?? files;
      const slugHint = opts?.slugHint !== undefined ? opts.slugHint : activeDemoSlug;

      setRunning(true);
      setStageEvent({ stage: 'queued', elapsed_ms: 0 });
      setExecError(null);

      try {
        const res = await executeCode(
          { mode: execMode, dialect: execDialect, files: execFiles, include_asm: true },
          {
            signal: controller.signal,
            onStage: (ev) => setStageEvent(ev),
          },
        );
        if (controller.signal.aborted) return;
        setApiOffline(false);
        setResult(res);
        if (res.visual) {
          setDeckTab('visual');
        } else if (execMode === 'antt_check' && res.status === 'proved') {
          setDeckTab('proof');
        } else if (opts?.preferAsm && res.assembly) {
          setDeckTab('asm');
        } else if (res.status === 'proof_failed' || res.status === 'compile_error') {
          setDeckTab(res.diagnostics?.length ? 'diagnostics' : 'output');
        } else {
          setDeckTab('output');
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        // If backend API is unreachable (network / 404 / 502), gracefully show preview output
        const isNetworkOrUnavailable =
          !(err instanceof ApiError) || err.status === 404 || err.status === 502 || err.status === 503;

        if (isNetworkOrUnavailable) {
          setApiOffline(true);
          const fallback = buildFallbackResult(slugHint, execFiles);
          setResult(fallback);
          setDeckTab(fallback.visual ? 'visual' : opts?.preferAsm ? 'asm' : 'output');
        } else {
          setExecError({
            message: err.message,
            recovery: err.recovery,
          });
          setResult(null);
          setDeckTab('output');
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setRunning(false);
          setStageEvent(null);
        }
      }
    },
    [mode, dialect, files, activeDemoSlug],
  );

  const loadDemo = useCallback(
    (demo: Demo, updateUrl = true, autoRun = true) => {
      setActiveDemoSlug(demo.slug);
      setActiveLessonSlug(null);
      setSidebarTab('demos');
      setMode(demo.mode);
      setDialect(demo.dialect);
      setFiles({ ...demo.files });
      setPristineFiles({ ...demo.files });
      setActiveFile(defaultFileFor(demo.files));
      setResult(null);
      setExecError(null);
      if (updateUrl) setNotice(null);
      if (updateUrl) {
        pushPath(demo.slug === 'rattle-jump' ? '/' : `/demo/${encodeURIComponent(demo.slug)}`);
      }
      if (autoRun) {
        void runExecution({
          mode: demo.mode,
          dialect: demo.dialect,
          files: demo.files,
          slugHint: demo.slug,
        });
      }
      if (isMobile) setMobilePane(demo.visual_hint && demo.visual_hint !== 'none' ? 'deck' : 'editor');
    },
    [runExecution, isMobile],
  );

  const loadLesson = useCallback(
    (lesson: Lesson, updateUrl = true, autoRun = true) => {
      setActiveLessonSlug(lesson.slug);
      setActiveDemoSlug(null);
      setSidebarTab('tour');
      setMode(lesson.mode);
      setDialect(lesson.dialect);
      setFiles({ ...lesson.files });
      setPristineFiles({ ...lesson.files });
      setActiveFile(defaultFileFor(lesson.files));
      setResult(null);
      setExecError(null);
      if (updateUrl) setNotice(null);
      if (updateUrl) {
        pushPath(`/lesson/${encodeURIComponent(lesson.slug)}`);
      }
      if (autoRun) {
        void runExecution({
          mode: lesson.mode,
          dialect: lesson.dialect,
          files: lesson.files,
          slugHint: null,
          preferAsm: lesson.highlight_asm,
        });
      }
      if (isMobile) setMobilePane('editor');
    },
    [runExecution, isMobile],
  );

  // Initial boot: fetch /api/v1/lessons, resolve route, auto-run rattle-jump on landing
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    const boot = async () => {
      const route = parseRoute();
      let loadedDemos = FALLBACK_PAYLOAD.demos;
      let loadedLessons = FALLBACK_PAYLOAD.lessons;

      try {
        const payload = await fetchLessons();
        if (payload.demos.length > 0) loadedDemos = payload.demos;
        if (payload.lessons.length > 0) loadedLessons = payload.lessons;
        setDemos(loadedDemos);
        setLessons(loadedLessons);
        setApiOffline(false);
      } catch {
        setApiOffline(true);
      }

      if (route.kind === 'share') {
        try {
          const snip = await fetchSnippet(route.id);
          setActiveDemoSlug(null);
          setActiveLessonSlug(null);
          setMode(snip.mode);
          setDialect(snip.dialect);
          setFiles({ ...snip.files });
          setPristineFiles({ ...snip.files });
          setActiveFile(defaultFileFor(snip.files));
          if (snip.result) {
            setResult(snip.result);
            setDeckTab(snip.result.visual ? 'visual' : 'output');
          } else {
            void runExecution({ mode: snip.mode, dialect: snip.dialect, files: snip.files, slugHint: null });
          }
          return;
        } catch {
          setNotice(`Shared snippet "${route.id}" was not found. Loaded default Rattle Jump demo.`);
          // Fall through to default landing demo
        }
      }

      if (route.kind === 'lesson') {
        const found = loadedLessons.find((l) => l.slug === route.slug);
        if (found) {
          loadLesson(found, false, true);
          return;
        }
      }

      if (route.kind === 'demo') {
        const found = loadedDemos.find((d) => d.slug === route.slug);
        if (found) {
          loadDemo(found, false, true);
          return;
        }
      }

      // Default landing: Rattle Jump immediately animated
      const landing = loadedDemos.find((d) => d.slug === 'rattle-jump') ?? loadedDemos[0];
      if (landing) {
        loadDemo(landing, false, true);
      }
    };

    void boot();
  }, [loadDemo, loadLesson, runExecution]);

  // Browser back/forward
  useEffect(() => {
    const onPop = () => {
      const route = parseRoute();
      if (route.kind === 'demo') {
        const d = demos.find((x) => x.slug === route.slug);
        if (d) loadDemo(d, false, true);
      } else if (route.kind === 'lesson') {
        const l = lessons.find((x) => x.slug === route.slug);
        if (l) loadLesson(l, false, true);
      } else if (route.kind === 'home') {
        const d = demos.find((x) => x.slug === 'rattle-jump') ?? demos[0];
        if (d) loadDemo(d, false, true);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [demos, lessons, loadDemo, loadLesson]);

  // Global keyboard shortcut (in case focus is outside Monaco)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        if (e.shiftKey) {
          setMode('prove_and_run');
          void runExecution({ mode: 'prove_and_run' });
        } else {
          void runExecution();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [runExecution]);

  const handleApplyBreakIt = (lesson: Lesson) => {
    const patch = lesson.break_it_patch;
    if (!patch) return;
    const targetFile = patch.file || Object.keys(files)[0];
    const current = files[targetFile] ?? '';
    let updated = current;
    if (patch.content !== undefined) {
      updated = patch.content;
    } else if (patch.find !== undefined && patch.replace !== undefined) {
      updated = current.replace(patch.find, patch.replace);
    }
    const nextFiles = { ...files, [targetFile]: updated };
    setFiles(nextFiles);
    setActiveFile(targetFile);
    if (isMobile) setMobilePane('editor');
    void runExecution({ mode: lesson.mode, dialect: lesson.dialect, files: nextFiles, slugHint: null });
  };

  const handleApplyDemoBreakIt = (demo: Demo) => {
    const patch = demo.break_it_patch;
    if (!patch) return;
    const targetFile = patch.file || defaultFileFor(files);
    const current = files[targetFile] ?? '';
    let updated = current;
    if (patch.content !== undefined) {
      updated = patch.content;
    } else if (patch.find !== undefined && patch.replace !== undefined) {
      updated = current.replace(patch.find, patch.replace);
    }
    const nextFiles = { ...files, [targetFile]: updated };
    setFiles(nextFiles);
    setActiveFile(targetFile);
    if (isMobile) setMobilePane('editor');
    void runExecution({
      mode: demo.mode,
      dialect: demo.dialect,
      files: nextFiles,
      slugHint: demo.slug,
    });
  };

  const handleDismissWelcome = useCallback(() => {
    setWelcomeOpen(false);
    try {
      localStorage.setItem(WELCOMED_STORAGE_KEY, '1');
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleModeChange = useCallback(
    (nextMode: ExecutionMode) => {
      const standaloneAntt = Boolean(files['main.antt'] && !files['src/main.rt']);
      if (standaloneAntt && nextMode !== 'antt_check') return;
      setMode(nextMode);
      void runExecution({ mode: nextMode });
    },
    [files, runExecution],
  );

  const handleSidebarTabChange = useCallback(
    (tab: SidebarTab) => {
      setSidebarTab(tab);
      if (tab === 'tour' && !activeLessonSlug && lessons.length > 0) {
        loadLesson(lessons[0], true, true);
      }
    },
    [activeLessonSlug, lessons, loadLesson],
  );

  const handleReset = () => {
    setFiles({ ...pristineFiles });
    if (!pristineFiles[activeFile]) setActiveFile(defaultFileFor(pristineFiles));
  };

  const handleJumpToDiagnostic = (diag: Diagnostic) => {
    const norm = (diag.file || '').replace(/^\/work\//, '').replace(/^\.\//, '');
    const target =
      Object.keys(files).find((k) => k === norm || (norm !== '' && k.endsWith(norm))) ||
      activeFile;
    setActiveFile(target);
    if (isMobile) setMobilePane('editor');
    setJumpTarget({ file: target, line: diag.line || 1, col: diag.col || 1, nonce: Date.now() });
  };

  const handlePrepareLivePlay = useCallback(async (): Promise<string | null> => {
    const playMode = mode === 'antt_check' ? 'prove_and_run' : mode;
    return await preparePlaySession({ mode: playMode, dialect, files });
  }, [mode, dialect, files]);

  const handleShare = async (): Promise<string | null> => {
    const activeDemo = demos.find((d) => d.slug === activeDemoSlug);
    const activeLesson = lessons.find((l) => l.slug === activeLessonSlug);
    const res = await shareSnippet({
      mode,
      dialect,
      files,
      title: activeDemo?.title || activeLesson?.title || 'Rattle snippet',
    });
    return res.url || `${window.location.origin}/s/${res.id}`;
  };

  const isDirty = JSON.stringify(files) !== JSON.stringify(pristineFiles);
  const currentDemo = demos.find((d) => d.slug === activeDemoSlug);
  const isPlayableDemo = Boolean(currentDemo?.playable);
  const isStandaloneAntt = Boolean(files['main.antt'] && !files['src/main.rt']);

  return (
    <div className="flex h-full flex-col bg-canvas text-ink overflow-hidden">
      <TopBar
        mode={mode}
        onModeChange={handleModeChange}
        running={running}
        isPlayableDemo={isPlayableDemo}
        isStandaloneAntt={isStandaloneAntt}
        onRun={() => void runExecution()}
        onCancel={() => abortRef.current?.abort()}
        stageEvent={stageEvent}
        result={result}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        onOpenExplainer={() => setExplainerOpen(true)}
        onShare={handleShare}
        apiOffline={apiOffline}
      />

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b px-3.5 py-1.5 text-[12px]"
          style={{
            borderColor: 'var(--verdict-warning)',
            backgroundColor: 'var(--verdict-warning-soft)',
            color: 'var(--ink)',
          }}
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 text-[11px] font-semibold text-muted hover:text-ink cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Workbench Area */}
      {isMobile ? (
        <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-hidden">
            {mobilePane === 'sidebar' && (
              <Sidebar
                activeTab={sidebarTab}
                onTabChange={handleSidebarTabChange}
                demos={demos}
                lessons={lessons}
                activeDemoSlug={activeDemoSlug}
                activeLessonSlug={activeLessonSlug}
                onSelectDemo={(slug) => {
                  const d = demos.find((x) => x.slug === slug);
                  if (d) loadDemo(d);
                }}
                onSelectLesson={(slug) => {
                  const l = lessons.find((x) => x.slug === slug);
                  if (l) loadLesson(l);
                }}
                onApplyBreakIt={handleApplyBreakIt}
                onApplyDemoBreakIt={handleApplyDemoBreakIt}
                onResetCurrent={handleReset}
                isDirty={isDirty}
              />
            )}
            {mobilePane === 'editor' && (
              <CodeEditor
                files={files}
                activeFile={activeFile}
                onSelectFile={setActiveFile}
                onChangeFile={(file, val) => setFiles((prev) => ({ ...prev, [file]: val }))}
                theme={theme}
                diagnostics={result?.diagnostics ?? []}
                jumpTarget={jumpTarget}
                onRun={() => void runExecution()}
                onProveAndRun={() => {
                  const next = isStandaloneAntt ? 'antt_check' : 'prove_and_run';
                  setMode(next);
                  void runExecution({ mode: next });
                }}
                isDirty={isDirty}
                onReset={handleReset}
              />
            )}
            {mobilePane === 'deck' && (
              <InspectionDeck
                activeTab={deckTab}
                onTabChange={setDeckTab}
                result={result}
                running={running}
                stageEvent={stageEvent}
                error={execError}
                theme={theme}
                onJumpToDiagnostic={handleJumpToDiagnostic}
                apiOffline={apiOffline}
                onPrepareLivePlay={handlePrepareLivePlay}
                files={files}
                mode={mode}
              />
            )}
          </div>

          {/* Mobile Bottom Nav */}
          <nav className="flex h-11 shrink-0 items-stretch border-t border-line bg-canvas">
            {(
              [
                { id: 'sidebar', label: 'Demos & Tour', icon: BookOpen },
                { id: 'editor', label: 'Code', icon: Code2 },
                { id: 'deck', label: 'Output / Play', icon: Eye },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = mobilePane === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setMobilePane(item.id)}
                  className={`flex flex-1 items-center justify-center gap-1.5 text-[12px] cursor-pointer border-t-2 ${
                    active
                      ? 'border-t-accent bg-surface text-ink font-semibold'
                      : 'border-t-transparent text-muted'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-hidden">
          <Group orientation="horizontal" id="rattle-workbench">
            {sidebarOpen && (
              <>
                <Panel
                  id="sidebar"
                  defaultSize="22%"
                  minSize="16%"
                  maxSize="36%"
                >
                  <Sidebar
                    activeTab={sidebarTab}
                    onTabChange={handleSidebarTabChange}
                    demos={demos}
                    lessons={lessons}
                    activeDemoSlug={activeDemoSlug}
                    activeLessonSlug={activeLessonSlug}
                    onSelectDemo={(slug) => {
                      const d = demos.find((x) => x.slug === slug);
                      if (d) loadDemo(d);
                    }}
                    onSelectLesson={(slug) => {
                      const l = lessons.find((x) => x.slug === slug);
                      if (l) loadLesson(l);
                    }}
                    onApplyBreakIt={handleApplyBreakIt}
                    onApplyDemoBreakIt={handleApplyDemoBreakIt}
                    onResetCurrent={handleReset}
                    isDirty={isDirty}
                  />
                </Panel>
                <Separator id="sep-left" />
              </>
            )}

            <Panel id="editor" defaultSize={sidebarOpen ? '40%' : '52%'} minSize="26%">
              <CodeEditor
                files={files}
                activeFile={activeFile}
                onSelectFile={setActiveFile}
                onChangeFile={(file, val) => setFiles((prev) => ({ ...prev, [file]: val }))}
                theme={theme}
                diagnostics={result?.diagnostics ?? []}
                jumpTarget={jumpTarget}
                onRun={() => void runExecution()}
                onProveAndRun={() => {
                  const next = isStandaloneAntt ? 'antt_check' : 'prove_and_run';
                  setMode(next);
                  void runExecution({ mode: next });
                }}
                isDirty={isDirty}
                onReset={handleReset}
              />
            </Panel>

            <Separator id="sep-right" />

            <Panel id="deck" defaultSize={sidebarOpen ? '38%' : '48%'} minSize="24%">
              <InspectionDeck
                activeTab={deckTab}
                onTabChange={setDeckTab}
                result={result}
                running={running}
                stageEvent={stageEvent}
                error={execError}
                theme={theme}
                onJumpToDiagnostic={handleJumpToDiagnostic}
                apiOffline={apiOffline}
                onPrepareLivePlay={handlePrepareLivePlay}
                files={files}
                mode={mode}
              />
            </Panel>
          </Group>
        </div>
      )}

      <WelcomeModal
        open={welcomeOpen}
        onDismiss={handleDismissWelcome}
        onStartDemo={(slug) => {
          handleDismissWelcome();
          const d = demos.find((x) => x.slug === slug);
          if (d) loadDemo(d);
        }}
        onStartLesson={(slug) => {
          handleDismissWelcome();
          const l = lessons.find((x) => x.slug === slug) ?? lessons[0];
          if (l) loadLesson(l);
        }}
      />

      <ExplainerModal
        open={explainerOpen}
        onClose={() => setExplainerOpen(false)}
        onJumpToDemo={(slug) => {
          const d = demos.find((x) => x.slug === slug);
          if (d) loadDemo(d);
        }}
        onJumpToLesson={(slug) => {
          const l = lessons.find((x) => x.slug === slug) ?? lessons[0];
          if (l) loadLesson(l);
        }}
      />
    </div>
  );
};
export default App;
