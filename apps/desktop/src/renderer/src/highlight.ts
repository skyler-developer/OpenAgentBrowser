// Syntax colouring for the agent panel's code blocks. Covers comments, strings, numbers, keywords and
// tags for the languages an agent most often prints; a language it does not know stays plain text.
// Regex based and dependency free on purpose: it is a reading aid for short snippets, not a parser,
// so it only needs to be right on ordinary code and cheap enough to run on every streamed token.

export type HighlightKind = "text" | "comment" | "string" | "number" | "keyword" | "tag";

export type HighlightToken = { text: string; kind: HighlightKind };

/** Blocks longer than this are shown plain: colouring a huge dump costs more than it helps. */
const MAX_HIGHLIGHT_CHARS = 30_000;

type Rule = {
  keywords: ReadonlySet<string>;
  /** Named groups name the token kinds; `ident` is a keyword only when the set contains it. */
  pattern: RegExp;
};

const JS_KEYWORDS = [
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "finally", "for", "from", "function", "get", "if",
  "implements", "import", "in", "instanceof", "interface", "let", "new", "of", "private", "protected",
  "public", "readonly", "return", "set", "static", "super", "switch", "this", "throw", "try", "type",
  "typeof", "var", "void", "while", "with", "yield", "true", "false", "null", "undefined",
];

const PYTHON_KEYWORDS = [
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else",
  "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not",
  "or", "pass", "raise", "return", "try", "while", "with", "yield", "None", "True", "False", "self",
];

const RUST_KEYWORDS = [
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "fn",
  "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self",
  "Self", "static", "struct", "super", "trait", "type", "unsafe", "use", "where", "while", "true", "false",
];

const GO_KEYWORDS = [
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func",
  "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select", "struct",
  "switch", "type", "var", "nil", "true", "false",
];

const SHELL_KEYWORDS = [
  "if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "function",
  "in", "select", "return", "export", "local", "readonly", "declare", "unset", "source", "alias",
  "break", "continue", "shift",
];

const SQL_KEYWORDS = [
  "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create", "table",
  "alter", "drop", "join", "inner", "left", "right", "outer", "on", "group", "by", "order", "having",
  "limit", "offset", "union", "all", "distinct", "as", "and", "or", "not", "null", "is", "in", "between",
  "like", "case", "when", "then", "else", "end", "with", "primary", "key", "index", "view", "exists",
  "desc", "asc", "count", "sum", "avg", "min", "max",
];

const IDENT = String.raw`[A-Za-z_$][\w$]*`;
const STRING = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`;

// Block comments and triple-quoted strings end at their closer or at the end of the code: a streaming
// block has no closer yet, and matching to the end keeps the scan linear instead of retrying every opener.
const clike = (keywords: readonly string[]): Rule => ({
  keywords: new Set(keywords),
  pattern: new RegExp(
    String.raw`(?<comment>//[^\n]*|/\*[\s\S]*?(?:\*/|$))|(?<string>${STRING}|` + "`(?:[^`\\\\]|\\\\.)*`)|(?<number>\\b\\d[\\w.]*\\b)|(?<ident>" + IDENT + ")",
    "g",
  ),
});

const RULES: Record<string, Rule> = {
  clike: clike(JS_KEYWORDS),
  rust: clike(RUST_KEYWORDS),
  go: clike(GO_KEYWORDS),
  python: {
    keywords: new Set(PYTHON_KEYWORDS),
    pattern: new RegExp(
      String.raw`(?<comment>#[^\n]*)|(?<string>"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|${STRING})|(?<number>\b\d[\w.]*\b)|(?<ident>[A-Za-z_]\w*)`,
      "g",
    ),
  },
  shell: {
    keywords: new Set(SHELL_KEYWORDS),
    pattern: new RegExp(String.raw`(?<comment>#[^\n]*)|(?<string>"(?:[^"\\]|\\.)*"|'[^']*')|(?<number>\b\d+\b)|(?<ident>[A-Za-z_]\w*)`, "g"),
  },
  json: {
    keywords: new Set(["true", "false", "null"]),
    pattern: new RegExp(String.raw`(?<string>"(?:[^"\\]|\\.)*")|(?<number>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(?<ident>${IDENT})`, "g"),
  },
  sql: {
    keywords: new Set(SQL_KEYWORDS),
    pattern: new RegExp(String.raw`(?<comment>--[^\n]*)|(?<string>'(?:[^']|'')*')|(?<number>\b\d+(?:\.\d+)?\b)|(?<ident>[A-Za-z_]\w*)`, "g"),
  },
  css: {
    keywords: new Set(),
    pattern: new RegExp(String.raw`(?<comment>/\*[\s\S]*?(?:\*/|$))|(?<string>${STRING})|(?<number>-?\b\d+(?:\.\d+)?(?:px|em|rem|%|s|ms|vh|vw|fr|deg)?\b)|(?<keyword>@[a-z-]+)`, "g"),
  },
  html: {
    keywords: new Set(),
    pattern: new RegExp(String.raw`(?<comment><!--[\s\S]*?-->)|(?<tag></?[A-Za-z][^>]*>?)`, "g"),
  },
};

/** Which rule a fence language maps to; undefined means the block is shown plain. */
const FAMILIES: Record<string, keyof typeof RULES> = {
  js: "clike", javascript: "clike", mjs: "clike", cjs: "clike", jsx: "clike", ts: "clike", typescript: "clike",
  tsx: "clike", java: "clike", c: "clike", cpp: "clike", csharp: "clike", cs: "clike", kotlin: "clike",
  swift: "clike", go: "go", rust: "rust", python: "python", py: "python", shell: "shell", bash: "shell",
  sh: "shell", zsh: "shell", console: "shell", json: "json", sql: "sql", css: "css", html: "html", xml: "html",
  svg: "html",
};

/** Splits code into coloured tokens, or returns null when the language has no rule or the block is too long. */
export function highlightCode(lang: string, code: string): HighlightToken[] | null {
  if (code.length > MAX_HIGHLIGHT_CHARS) return null;
  const family = FAMILIES[lang.toLowerCase()];
  const rule = family ? RULES[family] : undefined;
  if (!rule || !family) return null;
  const { keywords, pattern } = rule;
  const foldCase = family === "sql";
  const tokens: HighlightToken[] = [];
  const push = (text: string, kind: HighlightKind) => {
    if (text) tokens.push({ text, kind });
  };
  pattern.lastIndex = 0;
  let last = 0;
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    push(code.slice(last, match.index), "text");
    const groups = match.groups ?? {};
    if (groups.comment !== undefined) push(match[0], "comment");
    else if (groups.string !== undefined) push(match[0], "string");
    else if (groups.number !== undefined) push(match[0], "number");
    else if (groups.tag !== undefined) push(match[0], "tag");
    else if (groups.keyword !== undefined) push(match[0], "keyword");
    else if (groups.ident !== undefined) push(match[0], keywords.has(foldCase ? groups.ident.toLowerCase() : groups.ident) ? "keyword" : "text");
    else push(match[0], "text");
    last = match.index + match[0].length;
  }
  push(code.slice(last), "text");
  return tokens;
}
