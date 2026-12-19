import React, { useEffect, useRef } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { FileCode2, RotateCcw } from 'lucide-react';
import type { Diagnostic, FileMap, ThemeMode } from '../types';
import {
  languageForFile,
  RATTLE_THEME_DARK,
  RATTLE_THEME_LIGHT,
  registerRattleLanguages,
} from '../monaco/rattleLang';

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

    const fileDiags = diagnostics.filter(
      (d) => !d.file || d.file === currentFile || currentFile.endsWith(d.file),
    );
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
            const errCount = diagnostics.filter(
              (d) =>
                d.severity === 'error' &&
                (d.file === name || name.endsWith(d.file || '')),
            ).length;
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
          <span className="hidden xl:inline text-[11px] text-muted font-mono-math">
            Type \ for AnTT symbols
          </span>
        </div>
      </div>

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
