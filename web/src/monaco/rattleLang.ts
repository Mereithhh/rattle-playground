import type * as Monaco from 'monaco-editor';

export const RATTLE_LANG_ID = 'rattle';
export const ANTT_LANG_ID = 'antt';
export const RATTLE_THEME_DARK = 'rattle-dark';
export const RATTLE_THEME_LIGHT = 'rattle-light';

export interface LatexSymbol {
  trigger: string;
  symbol: string;
  label: string;
}

export const LATEX_SYMBOLS: LatexSymbol[] = [
  { trigger: '\\equiv', symbol: '≡', label: 'equivalence / definitional equality' },
  { trigger: '\\to', symbol: '→', label: 'function arrow' },
  { trigger: '\\times', symbol: '×', label: 'product / times' },
  { trigger: '\\uplus', symbol: '⊎', label: 'disjoint union / multiset sum' },
  { trigger: '\\N', symbol: 'ℕ', label: 'natural numbers' },
  { trigger: '\\Z', symbol: 'ℤ', label: 'integers' },
  { trigger: '\\vdash', symbol: '⊢', label: 'turnstile / entails' },
  { trigger: '\\ast', symbol: '∗', label: 'separating conjunction' },
  { trigger: '\\lambda', symbol: 'λ', label: 'lambda abstraction' },
  { trigger: '\\forall', symbol: '∀', label: 'universal quantifier' },
  { trigger: '\\exists', symbol: '∃', label: 'existential quantifier' },
  { trigger: '\\le', symbol: '≤', label: 'less than or equal' },
  { trigger: '\\ge', symbol: '≥', label: 'greater than or equal' },
  { trigger: '\\ne', symbol: '≠', label: 'not equal' },
  { trigger: '\\cdot', symbol: '·', label: 'center dot' },
  { trigger: '\\land', symbol: '∧', label: 'logical and' },
  { trigger: '\\lor', symbol: '∨', label: 'logical or' },
  { trigger: '\\neg', symbol: '¬', label: 'logical negation' },
  { trigger: '\\implies', symbol: '⇒', label: 'implication' },
  { trigger: '\\iff', symbol: '⇔', label: 'if and only if' },
  { trigger: '\\in', symbol: '∈', label: 'set membership' },
  { trigger: '\\mapsto', symbol: '↦', label: 'maps to' },
  { trigger: '\\empty', symbol: '∅', label: 'empty set' },
  { trigger: '\\alpha', symbol: 'α', label: 'Greek alpha' },
  { trigger: '\\beta', symbol: 'β', label: 'Greek beta' },
  { trigger: '\\Gamma', symbol: 'Γ', label: 'typing context Gamma' },
];

let registered = false;

export function registerRattleLanguages(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;

  monaco.languages.register({ id: RATTLE_LANG_ID, extensions: ['.rt'] });
  monaco.languages.register({ id: ANTT_LANG_ID, extensions: ['.antt'] });

  // Comment & bracket configs
  const bracketConfig: Monaco.languages.LanguageConfiguration = {
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
    brackets: [
      ['{', '}'],
      ['[', ']'],
      ['(', ')'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
    ],
    surroundingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
    ],
  };

  monaco.languages.setLanguageConfiguration(RATTLE_LANG_ID, bracketConfig);
  monaco.languages.setLanguageConfiguration(ANTT_LANG_ID, {
    ...bracketConfig,
    comments: { lineComment: '--', blockComment: ['{-', '-}'] },
  });

  // Rattle (.rt) Monarch tokenizer with embedded AnTT contract block highlighting
  monaco.languages.setMonarchTokensProvider(RATTLE_LANG_ID, {
    defaultToken: '',
    tokenPostfix: '.rt',
    keywords: [
      'fn', 'let', 'mut', 'const', 'static', 'struct', 'enum', 'impl', 'trait',
      'pub', 'mod', 'use', 'as', 'if', 'else', 'match', 'while', 'for', 'in',
      'loop', 'break', 'continue', 'return', 'where', 'type', 'unsafe', 'ref',
      'move', 'self', 'Self', 'super', 'crate', 'true', 'false', 'dyn', 'extern',
    ],
    contractKeywords: [
      'requires', 'ensures', 'ghost', 'invariant', 'decreases', 'proof', 'assert_by',
      'assert', 'spec', 'old', 'new', 'result',
    ],
    anttKeywords: [
      'from', 'use', 'abbrev', 'pub', 'mod', 'where', 'data', 'unfolding', 'refl',
      'length', 'fst', 'snd', 'forall', 'exists', 'Type', 'Prop', 'Set',
    ],
    typeKeywords: [
      'u8', 'u16', 'u32', 'u64', 'u128', 'usize',
      'i8', 'i16', 'i32', 'i64', 'i128', 'isize',
      'f32', 'f64', 'bool', 'char', 'str', 'String', 'Vec', 'Option', 'Result',
      'Some', 'None', 'Ok', 'Err', 'Box', 'Slice', 'Ptr', 'Nat', 'Int',
    ],
    unicodeOps: /[≡→×⊎ℕℤ∗⊢λ∀∃≤≥≠·∧∨¬⇒⇔∈↦∅αβΓ]/,
    operators: /[=><!~?:&|+\-*/^%]+/,
    tokenizer: {
      root: [
        // Attributes: #[total], #[never_panics], #[unconfined], #![dialect(Rust)]
        [/#!\[dialect\([^)]*\)\]/, 'annotation.dialect'],
        [/#\[(?:total|never_panics|unconfined|pure|spec|verified|ghost)(?:\([^)]*\))?\]/, 'annotation.proof'],
        [/#!?\[[^\]]*\]/, 'annotation'],

        // Contract blocks: requires { ... }, ensures { ... }, ghost { ... }
        [/\b(requires|ensures|ghost|invariant|decreases|proof)\b(\s*)(\{)/, [
          'keyword.contract',
          '',
          { token: 'delimiter.contract', bracket: '@open', next: '@contractBlock' },
        ]],

        // Comments
        [/\/\/.*$/, 'comment'],
        [/\/\*/, 'comment', '@comment'],

        // Strings & chars
        [/"([^"\\]|\\.)*$/, 'string.invalid'],
        [/"/, 'string', '@string'],
        [/'([^'\\]|\\.)'/, 'string.char'],
        [/'[a-zA-Z_]\w*/, 'type.lifetime'],

        // Macro calls
        [/[a-zA-Z_]\w*!/, 'function.macro'],

        // Identifiers & keywords
        [/[a-zA-Z_]\w*/, {
          cases: {
            '@contractKeywords': 'keyword.contract',
            '@keywords': 'keyword',
            '@typeKeywords': 'type',
            '@default': 'identifier',
          },
        }],

        // Numbers
        [/0x[0-9a-fA-F_]+/, 'number.hex'],
        [/0b[01_]+/, 'number.binary'],
        [/\d[\d_]*(\.\d[\d_]*)?/, 'number'],

        // Unicode AnTT operators
        [/@unicodeOps/, 'operator.math'],

        // Delimiters & operators
        [/[{}()[\]]/, '@brackets'],
        [/@operators/, 'operator'],
        [/[;,.:]/, 'delimiter'],
      ],
      contractBlock: [
        [/\{/, { token: 'delimiter.contract', bracket: '@open', next: '@contractBlock' }],
        [/\}/, { token: 'delimiter.contract', bracket: '@close', next: '@pop' }],
        [/\/\/.*$/, 'comment'],
        [/\/\*/, 'comment', '@comment'],
        [/"/, 'string', '@string'],
        [/@unicodeOps/, 'operator.math'],
        [/\b(old|new|result|self|true|false)\b/, 'variable.contract'],
        [/[a-zA-Z_]\w*/, {
          cases: {
            '@anttKeywords': 'keyword.antt',
            '@contractKeywords': 'keyword.contract',
            '@typeKeywords': 'type',
            '@default': 'identifier.contract',
          },
        }],
        [/\d[\d_]*/, 'number'],
        [/@operators/, 'operator.math'],
        [/[(),.:;[\]]/, 'delimiter.contract'],
        [/\s+/, ''],
      ],
      comment: [
        [/[^/*]+/, 'comment'],
        [/\*\//, 'comment', '@pop'],
        [/[/*]/, 'comment'],
      ],
      string: [
        [/[^\\"]+/, 'string'],
        [/\\./, 'string.escape'],
        [/"/, 'string', '@pop'],
      ],
    },
  });

  // Standalone AnTT (.antt) Monarch tokenizer
  monaco.languages.setMonarchTokensProvider(ANTT_LANG_ID, {
    defaultToken: '',
    tokenPostfix: '.antt',
    keywords: [
      'from', 'use', 'abbrev', 'pub', 'mod', 'where', 'data', 'unfolding',
      'refl', 'def', 'theorem', 'lemma', 'axiom', 'let', 'in', 'match', 'with',
      'forall', 'exists', 'fun', 'ind', 'record', 'open', 'import', 'as', 'by',
      'sym', 'trans', 'ap', 'transport', 'cong', 'qed', 'sorry', 'hole',
    ],
    typeKeywords: [
      'Type', 'Prop', 'Set', 'Path', 'Nat', 'Int', 'Bool', 'Unit', 'Empty',
      'List', 'Vec', 'Bag', 'Heap', 'Sep', 'State', 'I', 'i0', 'i1',
    ],
    unicodeOps: /[≡→×⊎ℕℤ∗⊢λ∀∃≤≥≠·∧∨¬⇒⇔∈↦∅αβΓ]/,
    operators: /[=><!~?:&|+\-*/^%]+/,
    tokenizer: {
      root: [
        [/--.*$/, 'comment'],
        [/\/\/.*$/, 'comment'],
        [/\{-/, 'comment', '@blockComment'],
        [/"/, 'string', '@string'],
        [/@unicodeOps/, 'operator.math'],
        [/[a-zA-Z_]\w*/, {
          cases: {
            '@keywords': 'keyword.antt',
            '@typeKeywords': 'type',
            '@default': 'identifier',
          },
        }],
        [/\d[\d_]*/, 'number'],
        [/[{}()[\]]/, '@brackets'],
        [/@operators/, 'operator'],
        [/[;,.:]/, 'delimiter'],
      ],
      blockComment: [
        [/[^-}]+/, 'comment'],
        [/-\}/, 'comment', '@pop'],
        [/[-}]/, 'comment'],
      ],
      string: [
        [/[^\\"]+/, 'string'],
        [/\\./, 'string.escape'],
        [/"/, 'string', '@pop'],
      ],
    },
  });

  // Matched Dark Theme (Graphite Workbench)
  monaco.editor.defineTheme(RATTLE_THEME_DARK, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: 'E6E9EF', background: '171A21' },
      { token: 'comment', foreground: '697387', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'D97736', fontStyle: 'bold' },
      { token: 'keyword.contract', foreground: '2EA06B', fontStyle: 'bold' },
      { token: 'keyword.antt', foreground: 'D49B2A', fontStyle: 'bold' },
      { token: 'annotation.proof', foreground: '2EA06B' },
      { token: 'annotation.dialect', foreground: 'D97736' },
      { token: 'annotation', foreground: '8B93A5' },
      { token: 'type', foreground: '8AB4D8' },
      { token: 'type.lifetime', foreground: '8B93A5' },
      { token: 'string', foreground: '9BC49C' },
      { token: 'string.char', foreground: '9BC49C' },
      { token: 'string.escape', foreground: 'D49B2A' },
      { token: 'number', foreground: 'D8A27C' },
      { token: 'number.hex', foreground: 'D8A27C' },
      { token: 'operator.math', foreground: 'E5B567' },
      { token: 'delimiter.contract', foreground: '2EA06B' },
      { token: 'variable.contract', foreground: 'E5B567', fontStyle: 'italic' },
      { token: 'identifier.contract', foreground: 'D8E6DF' },
      { token: 'function.macro', foreground: 'D97736' },
    ],
    colors: {
      'editor.background': '#171A21',
      'editor.foreground': '#E6E9EF',
      'editorLineNumber.foreground': '#565E70',
      'editorLineNumber.activeForeground': '#D97736',
      'editor.lineHighlightBackground': '#1E222B',
      'editor.selectionBackground': '#D9773640',
      'editor.inactiveSelectionBackground': '#262B3680',
      'editorCursor.foreground': '#D97736',
      'editorIndentGuide.background1': '#222731',
      'editorIndentGuide.activeBackground1': '#363D4D',
      'editorGutter.background': '#171A21',
      'editorError.foreground': '#E05252',
      'editorWarning.foreground': '#D49B2A',
      'editorWidget.background': '#1E222B',
      'editorWidget.border': '#262B36',
      'editorSuggestWidget.background': '#1E222B',
      'editorSuggestWidget.border': '#262B36',
      'editorSuggestWidget.selectedBackground': '#262B36',
      'scrollbarSlider.background': '#262B36AA',
      'scrollbarSlider.hoverBackground': '#8B93A566',
      'scrollbarSlider.activeBackground': '#8B93A5AA',
    },
  });

  // Matched Light Theme (Daylight Drafting)
  monaco.editor.defineTheme(RATTLE_THEME_LIGHT, {
    base: 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: '14171F', background: 'FFFFFF' },
      { token: 'comment', foreground: '7A8294', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'B85A1E', fontStyle: 'bold' },
      { token: 'keyword.contract', foreground: '1A7F4F', fontStyle: 'bold' },
      { token: 'keyword.antt', foreground: '9A6B0A', fontStyle: 'bold' },
      { token: 'annotation.proof', foreground: '1A7F4F' },
      { token: 'annotation.dialect', foreground: 'B85A1E' },
      { token: 'annotation', foreground: '5A6275' },
      { token: 'type', foreground: '255682' },
      { token: 'type.lifetime', foreground: '5A6275' },
      { token: 'string', foreground: '2F6F47' },
      { token: 'string.char', foreground: '2F6F47' },
      { token: 'string.escape', foreground: '9A6B0A' },
      { token: 'number', foreground: '9A4A18' },
      { token: 'number.hex', foreground: '9A4A18' },
      { token: 'operator.math', foreground: '9A6B0A' },
      { token: 'delimiter.contract', foreground: '1A7F4F' },
      { token: 'variable.contract', foreground: '9A6B0A', fontStyle: 'italic' },
      { token: 'identifier.contract', foreground: '183D2D' },
      { token: 'function.macro', foreground: 'B85A1E' },
    ],
    colors: {
      'editor.background': '#FFFFFF',
      'editor.foreground': '#14171F',
      'editorLineNumber.foreground': '#949CAD',
      'editorLineNumber.activeForeground': '#B85A1E',
      'editor.lineHighlightBackground': '#F6F7F9',
      'editor.selectionBackground': '#B85A1E2E',
      'editor.inactiveSelectionBackground': '#DFE3EB80',
      'editorCursor.foreground': '#B85A1E',
      'editorIndentGuide.background1': '#ECEFF4',
      'editorIndentGuide.activeBackground1': '#CBD2DE',
      'editorGutter.background': '#FFFFFF',
      'editorError.foreground': '#C53030',
      'editorWarning.foreground': '#9A6B0A',
      'editorWidget.background': '#FFFFFF',
      'editorWidget.border': '#DFE3EB',
      'editorSuggestWidget.background': '#FFFFFF',
      'editorSuggestWidget.border': '#DFE3EB',
      'editorSuggestWidget.selectedBackground': '#ECEFF4',
    },
  });

  // LaTeX-style Unicode math completion provider for both .rt and .antt
  const provider: Monaco.languages.CompletionItemProvider = {
    triggerCharacters: ['\\'],
    provideCompletionItems(model, position) {
      const line = model.getLineContent(position.lineNumber);
      const before = line.slice(0, position.column - 1);
      const match = before.match(/\\[a-zA-Z]*$/);
      if (!match) return { suggestions: [] };
      const startCol = position.column - match[0].length;
      const range: Monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: startCol,
        endColumn: position.column,
      };
      return {
        suggestions: LATEX_SYMBOLS.map((item) => ({
          label: `${item.trigger}  →  ${item.symbol}`,
          kind: monaco.languages.CompletionItemKind.Operator,
          insertText: item.symbol,
          detail: item.label,
          filterText: item.trigger,
          sortText: item.trigger,
          range,
        })),
      };
    },
  };

  monaco.languages.registerCompletionItemProvider(RATTLE_LANG_ID, provider);
  monaco.languages.registerCompletionItemProvider(ANTT_LANG_ID, provider);
}

export function languageForFile(filename: string): string {
  if (filename.endsWith('.antt')) return ANTT_LANG_ID;
  if (filename.endsWith('.rt') || filename.endsWith('.rs')) return RATTLE_LANG_ID;
  return 'plaintext';
}
