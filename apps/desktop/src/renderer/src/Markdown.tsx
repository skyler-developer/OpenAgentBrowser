// Lightweight Markdown renderer for agent/user messages (panel UI v1 spec §5).
// Supported subset, deliberately small: headings h1–h3, paragraphs, unordered/ordered lists,
// fenced code blocks, blockquotes, horizontal rules and simple tables; inline code, bold,
// italic and links. Everything becomes React nodes, so text is escaped by React itself:
// no dangerouslySetInnerHTML, no HTML pass-through, no third-party parser.
// Each block ends with a "\n" text node so the row's textContent keeps paragraph breaks
// (the capability bench asserts on that text).

import { useMemo, useState } from "react";

type Block =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; lines: string[] }
  | { type: "code"; lang: string; code: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "quote"; lines: string[] }
  | { type: "hr" }
  | { type: "table"; header: string[]; rows: string[][] };

export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  return (
    <div className="md">
      {blocks.map((block, index) => (
        <MdBlock key={index} block={block} />
      ))}
    </div>
  );
}

function MdBlock({ block }: { block: Block }) {
  switch (block.type) {
    case "heading": {
      const Tag = (`h${block.level}`) as "h1" | "h2" | "h3";
      return (
        <>
          <Tag className={`md-h${block.level}`}>{parseInline(block.text)}</Tag>
          {"\n"}
        </>
      );
    }
    case "paragraph":
      return (
        <>
          <p className="md-p">
            {block.lines.map((line, index) => (
              <span key={index}>
                {index > 0 ? <br /> : null}
                {parseInline(line)}
              </span>
            ))}
          </p>
          {"\n"}
        </>
      );
    case "code":
      return <MdCode code={block.code} />;
    case "list": {
      const items = block.items.map((item, index) => <li key={index}>{parseInline(item)}</li>);
      return (
        <>
          {block.ordered ? <ol className="md-list">{items}</ol> : <ul className="md-list">{items}</ul>}
          {"\n"}
        </>
      );
    }
    case "quote":
      return (
        <>
          <blockquote className="md-quote">
            {block.lines.map((line, index) => (
              <p key={index}>{parseInline(line)}</p>
            ))}
          </blockquote>
          {"\n"}
        </>
      );
    case "hr":
      return (
        <>
          <hr className="md-hr" />
          {"\n"}
        </>
      );
    case "table":
      return (
        <>
          <div className="md-table-wrap" tabIndex={0}>
            <table className="md-table">
              <thead>
                <tr>
                  {block.header.map((cell, index) => (
                    <th key={index}>{parseInline(cell)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex}>{parseInline(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {"\n"}
        </>
      );
  }
}

function MdCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="md-code">
      <pre className="md-code-pre" tabIndex={0}>
        <code>{code}</code>
      </pre>
      <button
        className="md-copy"
        aria-label="复制代码"
        onClick={() => {
          void copyText(code).then((ok) => {
            if (!ok) return;
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          });
        }}
      >
        {copied ? "已复制" : "复制"}
      </button>
    </div>
  );
}

/** Clipboard without IPC: the async API needs a secure context, so fall back to the legacy path
 * that also works when the shell is loaded from file://. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand("copy");
    } finally {
      area.remove();
      previousFocus?.focus({ preventScroll: true });
    }
  }
}

const FENCE = /^\s*```(\w*)\s*$/;
const HEADING = /^(#{1,3})\s+(.*)$/;
const HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const UL = /^\s*[-*+]\s+(.*)$/;
const OL = /^\s*(\d+)[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  const takeWhile = (test: (line: string) => boolean): string[] => {
    const out: string[] = [];
    while (index < lines.length && test(lines[index]!)) out.push(lines[index++]!);
    return out;
  };

  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const lang = fence[1] ?? "";
      index += 1;
      const body: string[] = [];
      // An unclosed fence degrades to "rest of the message is code".
      while (index < lines.length && !FENCE.test(lines[index]!)) body.push(lines[index++]!);
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", lang, code: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: Math.min(3, heading[1]!.length) as 1 | 2 | 3, text: heading[2]!.trim() });
      index += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: "hr" });
      index += 1;
      continue;
    }

    if (TABLE_ROW.test(line) && index + 1 < lines.length && TABLE_SEP.test(lines[index + 1]!)) {
      const header = splitRow(line);
      index += 2;
      const rows = takeWhile((candidate) => TABLE_ROW.test(candidate)).map(splitRow);
      blocks.push({ type: "table", header, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted = takeWhile((candidate) => QUOTE.test(candidate)).map((row) => QUOTE.exec(row)![1] ?? "");
      blocks.push({ type: "quote", lines: quoted });
      continue;
    }

    if (UL.test(line)) {
      const items = takeWhile((candidate) => UL.test(candidate)).map((row) => UL.exec(row)![1] ?? "");
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (OL.test(line)) {
      const items = takeWhile((candidate) => OL.test(candidate)).map((row) => OL.exec(row)![2] ?? "");
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // Paragraph: consecutive plain lines until a blank line or another block start.
    const start = index;
    while (index < lines.length && lines[index]!.trim() && !startsBlock(lines[index]!)) index += 1;
    // Guard: a line that starts a block we did not match is still emitted as text, not dropped.
    if (index === start) index += 1;
    blocks.push({ type: "paragraph", lines: lines.slice(start, index) });
  }
  return blocks;
}

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || UL.test(line) || OL.test(line) || QUOTE.test(line) || TABLE_ROW.test(line);
}

function splitRow(line: string): string[] {
  const inner = TABLE_ROW.exec(line)?.[1] ?? line;
  return inner.split("|").map((cell) => cell.trim());
}

/** Inline pass: code spans win over everything (their content is literal), then bold, italic and
 * links. Anything else stays text; React escapes it. Only http(s)/mailto links become anchors. */
function parseInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[[^\]]+\]\(([^)\s]+)\))/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith("`")) {
      nodes.push(
        <code className="md-inline-code" key={nodes.length}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={nodes.length}>{parseInline(token.slice(2, -2))}</strong>);
    } else if (token.startsWith("*")) {
      nodes.push(<em key={nodes.length}>{parseInline(token.slice(1, -1))}</em>);
    } else {
      const label = /\[([^\]]+)\]/.exec(token)?.[1] ?? token;
      const href = match[5] ?? "";
      nodes.push(
        /^(https?:|mailto:)/i.test(href) ? (
          <a
            className="md-link"
            key={nodes.length}
            href={href}
            rel="noopener noreferrer"
            onClick={(event) => {
              // Links open in a new tab (not the current page): the panel is a reading surface.
              event.preventDefault();
              void window.oab.tabs.create(href);
            }}
          >
            {label}
          </a>
        ) : (
          <span key={nodes.length}>{label}</span>
        ),
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
