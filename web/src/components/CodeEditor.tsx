import React, { useEffect, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { FileCode2, RotateCcw, Sigma } from 'lucide-react';
import type { Diagnostic, FileMap, ThemeMode } from '../types';
import {
  languageForFile,
  RATTLE_THEME_DARK,
  RATTLE_THEME_LIGHT,
  registerRattleLanguages,
} from '../monaco/rattleLang';

const QUICK_MATH_SYMBOLS = [
  { symbol: '≡', trigger: '\\equiv', desc: 'Equivalence / equality' },
  { symbol: '→', trigger: '\\to', desc: 'Function arrow' },
  { symbol: 'ℕ', trigger: '\\N', desc: 'Natural numbers' },
  { symbol: '≤', trigger: '\\le', desc: 'Less than or equal' },
  { symbol: '≥', trigger: '\\ge', desc: 'Greater than or equal' },
  { symbol: '×', trigger: '\\times', desc: 'Product / logical AND' },
  { symbol: '⊎', trigger: '\\uplus', desc: 'Sum / logical OR' },
  { symbol: '∙', trigger: '\\cdot', desc: 'Path composition' },
  { symbol: 'λ', trigger: '\\lambda', desc: 'Lambda abstraction' },
  { symbol: '∷', trigger: '::', desc: 'List / bag cons' },
  { symbol: '∀', trigger: '\\forall', desc: 'Universal quantifier' },
  { symbol: '∃', trigger: '\\exists', desc: 'Existential quantifier' },
  { symbol: '⊢', trigger: '\\vdash', desc: 'Turnstile / entails' },
] as const;

interface CodeEditorProps {
  files: FileMap;
  activeFile: string;
  onSelectFile: (filename: string) => void;
  onChangeFile: (filename: string, content: string) => void;
  theme: ThemeMode;
  diagnostics: Diagnostic[];
  jumpTarget: { file: string; line: number; col: number; nonce: number } | null;
  onRun: () => void;
  onProveAndRun: () => void;
  isDirty?: boolean;
  onReset?: () => void;
}

export const CodeEditor: React.FC<CodeEditorProps> = ({
  files,
  activeFile,
  onSelectFile,
  onChangeFile,
  theme,
  diagnostics,
  jumpTarget,
  onRun,
  onProveAndRun,
  isDirty,
  onReset,
}) => {
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const onRunRef = useRef(onRun);
  const onProveRef = useRef(onProveAndRun);

  onRunRef.current = onRun;
  onProveRef.current = onProveAndRun;

  const filenames = Object.keys(files);
  const currentFile = files[activeFile] !== undefined ? activeFile : filenames[0] || 'src/main.rt';
  const currentContent = files[currentFile] ?? '';
  const isAnttFile = currentFile.endsWith('.antt');
  const isPlainRattle =
    currentFile.endsWith('.rt') && !currentContent.includes('#![dialect(Rust)]');
  const [symbolsOverride, setSymbolsOverride] = useState<boolean | null>(null);
  const showSymbolBar = symbolsOverride ?? (isAnttFile || isPlainRattle);

  const insertSymbol = (symbol: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;
    editor.executeEdits('antt-symbol-bar', [
      {
        range: selection,
        text: symbol,
        forceMoveMarkers: true,
      },
    ]);
    editor.focus();
  };

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    registerRattleLanguages(monaco);
    monaco.editor.setTheme(theme === 'dark' ? RATTLE_THEME_DARK : RATTLE_THEME_LIGHT);

    // Keybindings: Cmd/Ctrl+Enter -> Run, Cmd/Ctrl+Shift+Enter -> Prove & Run
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      onRunRef.current();
    });
    editor.addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter,
      () => {
        onProveRef.current();
      },
    );
  };

  // Sync theme
  useEffect(() => {
    if (monacoRef.current) {
      monacoRef.current.editor.setTheme(
        theme === 'dark' ? RATTLE_THEME_DARK : RATTLE_THEME_LIGHT,
      );
    }
  }, [theme]);

  // Apply diagnostic markers
  useEffect(() => {
    const monaco = monacoRef.current;
    const editor = editorRef.current;
    if (!monaco || !editor) return;
    const model = editor.getModel();
    if (!model) return;

    const normFile = (f?: string) => (f || '').replace(/^\/work\//, '').replace(/^\.\//, '');
    const fileDiags = diagnostics.filter((d) => {
      const df = normFile(d.file);
      return !df || df === currentFile || currentFile.endsWith(df);
    });
    const markers: Monaco.editor.IMarkerData[] = fileDiags.map((d) => {
      const startLine = Math.max(1, d.line || 1);
      const startCol = Math.max(1, d.col || 1);
      const maxLine = model.getLineCount();
      const clampedLine = Math.min(startLine, maxLine);
      const endLine = d.end_line
        ? Math.min(Math.max(clampedLine, d.end_line), maxLine)
        : clampedLine;
      const lineLen = model.getLineLength(endLine) + 1;
      return {
        severity:
          d.severity === 'warning'
            ? monaco.MarkerSeverity.Warning
            : d.severity === 'note'
              ? monaco.MarkerSeverity.Info
              : monaco.MarkerSeverity.Error,
        message: d.message,
        startLineNumber: clampedLine,
        startColumn: startCol,
        endLineNumber: endLine,
        endColumn: d.end_col ? d.end_col : Math.max(startCol + 1, lineLen),
      };
    });
    monaco.editor.setModelMarkers(model, 'rattle', markers);
  }, [diagnostics, currentFile, currentContent]);

  // Handle jump-to-line from Diagnostics panel
  useEffect(() => {
    if (!jumpTarget || !editorRef.current) return;
    if (jumpTarget.file && jumpTarget.file !== currentFile) return;
    const editor = editorRef.current;
    const line = Math.max(1, jumpTarget.line);
    const col = Math.max(1, jumpTarget.col || 1);
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: col });
    editor.focus();
  }, [jumpTarget, currentFile]);

  return (
    <div className="flex h-full flex-col bg-surface overflow-hidden">
      {/* Multi-file tab strip */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line bg-canvas px-1 overflow-x-auto">
        <div className="flex items-center h-full">
          {filenames.map((name) => {
            const active = name === currentFile;
            const errCount = diagnostics.filter((d) => {
              const df = (d.file || '').replace(/^\/work\//, '').replace(/^\.\//, '');
              return d.severity === 'error' && (df === name || (df !== '' && name.endsWith(df)));
            }).length;
            const isAntt = name.endsWith('.antt');
            return (
              <button
                key={name}
                type="button"
                onClick={() => onSelectFile(name)}
                className={`relative flex h-full items-center gap-1.5 px-3 text-[12px] font-mono-math whitespace-nowrap transition-colors cursor-pointer border-r border-line ${
                  active
                    ? 'bg-surface text-ink font-semibold'
                    : 'bg-canvas text-muted hover:text-ink hover:bg-surface-elevated/50'
                }`}
              >
                <FileCode2
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isAntt ? 'text-warning' : active ? 'text-accent' : 'text-muted'
                  }`}
                  strokeWidth={1.75}
                />
                <span>{name}</span>
                {errCount > 0 && (
                  <span
                    className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center px-1 text-[10px] font-semibold tabular-nums"
                    style={{
                      backgroundColor: 'var(--verdict-failed-soft)',
                      color: 'var(--verdict-failed)',
                    }}
                  >
                    {errCount}
                  </span>
                )}
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-accent" />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 pr-2 shrink-0">
          {isDirty && onReset && (
            <button
              type="button"
              onClick={onReset}
              title="Reset files to preset"
              className="flex items-center gap-1 px-1.5 py-0.5 text-[11px] text-muted hover:text-ink transition-colors cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setSymbolsOverride((prev) => !(prev ?? (isAnttFile || isPlainRattle)))}
            aria-pressed={showSymbolBar}
            title="Toggle AnTT math symbols bar (or type \ in editor)"
            className={`flex items-center gap-1 border px-1.5 py-0.5 text-[11px] font-mono-math transition-colors cursor-pointer ${
              showSymbolBar
                ? 'border-line bg-surface-elevated text-ink'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            <Sigma className="h-3 w-3" strokeWidth={2} />
            <span className="hidden sm:inline">Symbols</span>
          </button>
        </div>
      </div>

      {/* Quick-Insert AnTT Math Symbols Bar */}
      {showSymbolBar && (
        <div className="flex shrink-0 items-center gap-1 border-b border-line bg-surface px-2 py-1 overflow-x-auto">
          <span className="shrink-0 pr-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
            Math
          </span>
          {QUICK_MATH_SYMBOLS.map((item) => (
            <button
              key={item.symbol}
              type="button"
              onClick={() => insertSymbol(item.symbol)}
              title={`${item.desc} (${item.trigger})`}
              className="flex h-6 min-w-6 shrink-0 items-center justify-center border border-line bg-canvas px-1.5 font-mono-math text-[13px] text-ink hover:border-accent hover:text-accent transition-colors cursor-pointer"
            >
              {item.symbol}
            </button>
          ))}
        </div>
      )}

      {/* Monaco Editor */}
      <div className="flex-1 min-h-0">
        <Editor
          path={currentFile}
          language={languageForFile(currentFile)}
          value={currentContent}
          theme={theme === 'dark' ? RATTLE_THEME_DARK : RATTLE_THEME_LIGHT}
          onMount={handleMount}
          beforeMount={registerRattleLanguages}
          onChange={(val) => onChangeFile(currentFile, val ?? '')}
          options={{
            fontFamily:
              '"JetBrains Mono", "Noto Sans Math", ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 13.5,
            lineHeight: 22,
            fontLigatures: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            automaticLayout: true,
            tabSize: 4,
            insertSpaces: true,
            padding: { top: 12, bottom: 12 },
            renderLineHighlight: 'line',
            lineNumbersMinChars: 3,
            smoothScrolling: true,
            cursorBlinking: 'solid',
            cursorSmoothCaretAnimation: 'off',
            bracketPairColorization: { enabled: true },
            wordWrap: 'off',
            scrollbar: {
              verticalScrollbarSize: 8,
              horizontalScrollbarSize: 8,
            },
          }}
        />
      </div>
    </div>
  );
};
