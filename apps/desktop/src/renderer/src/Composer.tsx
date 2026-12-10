// The composer: a plain-text editor (Lexical) that also holds pasted images, selection quotes and tab
// references as inline chips, the way Tabbit's input does. A chip is an atomic inline node: the caret
// steps over it, Backspace removes it whole, and it copies as its text form.
//
// The typed text and the images are read from the editor state and reported through `onChange`, so
// the panel never keeps a second copy of the draft. The structured form (`segmentsHtml`) is built
// from the same state when the prompt is sent.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import {
  $getRoot, $getSelection, $isElementNode, $isLineBreakNode, $isRangeSelection, $isTextNode,
  BLUR_COMMAND, COMMAND_PRIORITY_HIGH, DecoratorNode, FOCUS_COMMAND, KEY_DOWN_COMMAND, KEY_ENTER_COMMAND,
  CLEAR_HISTORY_COMMAND, LineBreakNode, PASTE_COMMAND, ParagraphNode, TextNode, mergeRegister,
  type EditorState, type LexicalEditor, type NodeKey, type PasteCommandType, type SerializedLexicalNode, type Spread,
} from "lexical";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ImageChip } from "./ImageChip";
import { PanelIcon } from "./PanelIcon";

/** Most images one prompt may carry; the main process refuses more, so extra ones are not added. */
const MAX_PASTE_IMAGES = 9;
/** Byte limit per image, the same as `MAX_PROMPT_IMAGE_BYTES` in main/prompt-images.ts. An oversized
 * paste is refused here with a clear message instead of travelling over IPC to be refused there. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Most selected text one quote chip carries; longer selections are cut and marked. */
const MAX_QUOTE_CHARS = 2000;

/** An image pasted into the composer. The data URL is both the preview and what the prompt sends. */
export interface ComposerImage {
  id: number;
  name: string;
  mimeType: string;
  dataUrl: string;
}

/** Text selected on a page (F1): quoted into the composer as a chip, never sent by itself.
 * `live` marks the one chip mirroring the page's current selection: a new selection replaces it
 * and a cleared selection removes it. It is never part of the saved draft until it is sent. */
export interface ComposerQuote {
  id: number;
  /** The page it was selected on, for display. */
  origin: string;
  /** The selected text, already trimmed by the shell. */
  text: string;
  live?: boolean;
  /** The page's URL and shell tab, so the prompt can reference the page the text came from. */
  url?: string;
  tabId?: string;
}

/** A tab the user referenced with `@`: the agent reads the page itself before the prompt runs. */
export interface ComposerReference {
  id: number;
  tabId: string;
  title: string;
  url: string;
}

/** The draft: typed text (chips excluded) and the images in document order. */
export interface ComposerValue {
  text: string;
  images: ComposerImage[];
}

/** One piece of the editor content in order, for snapshot and restore. */
export type ComposerSegment = { type: "text"; text: string } | { type: "linebreak" } | { type: "image"; image: ComposerImage } | { type: "quote"; quote: ComposerQuote } | { type: "reference"; reference: ComposerReference };

/** What the panel may ask of the editor. */
export interface ComposerHandle {
  focus(options?: FocusOptions): void;
  clear(): void;
  /** Replaces the typed text and keeps the pasted images, moved after the new text. */
  setText(text: string): void;
  getValue(): ComposerValue;
  /** The content in order; `restore` puts exactly that back. */
  snapshot(): ComposerSegment[];
  restore(segments: ComposerSegment[]): void;
  insertImages(images: ComposerImage[]): void;
  /** Puts a tab reference chip at the caret, or at the end when the editor has no caret. */
  insertReference(reference: ComposerReference): void;
  /** Mirrors the page's live selection as the composer's one live quote chip (F1): a different
   * selection replaces it, the same text keeps it, and `null` (selection cleared) removes it.
   * Returns false when the incoming text is unchanged and the chip stays where it was. */
  updateLiveQuote(origin: string, text: string | null, url?: string, tabId?: string): boolean;
}

/** Facts about the caret that key handling needs; read from the committed editor state. */
export interface ComposerKeyContext {
  isEmpty: boolean;
  isAtEnd: boolean;
}

export interface ComposerProps {
  placeholder: string;
  ariaKeyshortcuts: string;
  onChange(value: ComposerValue): void;
  /** Enter without Shift. The browser's line break is suppressed for it. */
  onEnter(event: KeyboardEvent): void;
  /** Sees every key down before the editor acts on it; return true to keep the key from the editor. */
  onKeyDown?(event: KeyboardEvent, context: ComposerKeyContext): boolean;
  onFocus(): void;
  onBlur(): void;
  onCompositionStart(): void;
  onCompositionEnd(): void;
  /** More images were pasted than the limit allows; `count` were dropped. */
  onOverflow(count: number): void;
  /** An image could not be read from the clipboard. */
  onReadFailure(): void;
  /** A pasted image exceeds the per-image size limit and was not added. */
  onTooLarge(limitMb: number): void;
  /** Images were pasted while the editor had no caret (it lost focus while reading them); none was added. */
  onDropped(count: number): void;
}

const readDataUrl = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("image could not be read"));
    reader.readAsDataURL(file);
  });

const isComposing = (event: KeyboardEvent | null) => event !== null && (event.isComposing || event.keyCode === 229);

// ---------------------------------------------------------------- node and chip

interface SerializedImageChipNode extends Spread<{ image: ComposerImage }, SerializedLexicalNode> {
  type: "composer-image-chip";
  version: 1;
}

/** An inline atomic chip for one pasted image; its text form is `@name`, which is what a copy yields. */
class ImageChipNode extends DecoratorNode<ReactElement> {
  __image: ComposerImage;

  constructor(image: ComposerImage, key?: NodeKey) {
    super(key);
    this.__image = image;
  }

  static override getType(): string {
    return "composer-image-chip";
  }

  static override clone(node: ImageChipNode): ImageChipNode {
    return new ImageChipNode(node.__image, node.__key);
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "composer-chip-node";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override getTextContent(): string {
    return `@${this.__image.name}`;
  }

  /** The HTML form of the chip for Lexical's HTML serialisation; pasting it back gives plain text. */
  override exportDOM(): { element: HTMLElement } {
    const element = document.createElement("span");
    element.textContent = this.getTextContent();
    return { element };
  }

  override decorate(): ReactElement {
    return <DraftChip node={this} />;
  }

  override exportJSON(): SerializedImageChipNode {
    return { type: "composer-image-chip", version: 1, image: this.__image };
  }

  static override importJSON(json: SerializedLexicalNode): ImageChipNode {
    return new ImageChipNode((json as SerializedImageChipNode).image);
  }
}

function $createImageChipNode(image: ComposerImage): ImageChipNode {
  return new ImageChipNode(image);
}

interface SerializedQuoteChipNode extends Spread<{ quote: ComposerQuote }, SerializedLexicalNode> {
  type: "composer-quote-chip";
  version: 1;
}

/** An inline atomic chip for text selected on a page (F1); it decorates into a quoted excerpt with
 * its origin, and its text form is the excerpt itself so a plain copy still reads. */
class QuoteChipNode extends DecoratorNode<ReactElement> {
  __quote: ComposerQuote;

  constructor(quote: ComposerQuote, key?: NodeKey) {
    super(key);
    this.__quote = quote;
  }

  static override getType(): string {
    return "composer-quote-chip";
  }

  static override clone(node: QuoteChipNode): QuoteChipNode {
    return new QuoteChipNode(node.__quote, node.__key);
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "composer-chip-node";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override getTextContent(): string {
    return this.__quote.text;
  }

  override exportDOM(): { element: HTMLElement } {
    const element = document.createElement("blockquote");
    element.textContent = this.getTextContent();
    return { element };
  }

  override decorate(): ReactElement {
    return <QuoteChip node={this} />;
  }

  override exportJSON(): SerializedQuoteChipNode {
    return { type: "composer-quote-chip", version: 1, quote: this.__quote };
  }

  static override importJSON(json: SerializedLexicalNode): QuoteChipNode {
    return new QuoteChipNode((json as SerializedQuoteChipNode).quote);
  }
}

function $createQuoteChipNode(quote: ComposerQuote): QuoteChipNode {
  return new QuoteChipNode(quote);
}

interface SerializedReferenceChipNode extends Spread<{ reference: ComposerReference }, SerializedLexicalNode> {
  type: "composer-reference-chip";
  version: 1;
}

/** An inline atomic chip for a tab the user referenced with `@`; its text form is `@title`. */
class ReferenceChipNode extends DecoratorNode<ReactElement> {
  __reference: ComposerReference;

  constructor(reference: ComposerReference, key?: NodeKey) {
    super(key);
    this.__reference = reference;
  }

  static override getType(): string {
    return "composer-reference-chip";
  }

  static override clone(node: ReferenceChipNode): ReferenceChipNode {
    return new ReferenceChipNode(node.__reference, node.__key);
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "composer-chip-node";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override getTextContent(): string {
    return `@${this.__reference.title || this.__reference.url}`;
  }

  override exportDOM(): { element: HTMLElement } {
    const element = document.createElement("span");
    element.textContent = this.getTextContent();
    return { element };
  }

  override decorate(): ReactElement {
    return <ReferenceChip node={this} />;
  }

  override exportJSON(): SerializedReferenceChipNode {
    return { type: "composer-reference-chip", version: 1, reference: this.__reference };
  }

  static override importJSON(json: SerializedLexicalNode): ReferenceChipNode {
    return new ReferenceChipNode((json as SerializedReferenceChipNode).reference);
  }
}

function $createReferenceChipNode(reference: ComposerReference): ReferenceChipNode {
  return new ReferenceChipNode(reference);
}

/** Decorates a quote chip: origin label, excerpt, Remove control. */
function QuoteChip({ node }: { node: QuoteChipNode }) {
  const [editor] = useLexicalComposerContext();
  const quote = node.__quote;
  const remove = () => {
    editor.update(() => {
      node.selectPrevious();
      node.remove();
    });
    editor.focus();
  };
  const clipped = quote.text.length > 120 ? `${quote.text.slice(0, 120)}…` : quote.text;
  return (
    <span className="quote-chip" title={`选自 ${quote.origin}：\n${quote.text.slice(0, 600)}`}>
      <span className="quote-chip-origin">{quote.origin}</span>
      <span className="quote-chip-text">“{clipped}”</span>
      <button type="button" className="quote-chip-remove" aria-label={`移除来自 ${quote.origin} 的选文引用`} onClick={remove}>×</button>
    </span>
  );
}

/** Decorates a tab reference chip: page icon, title, Remove control. */
function ReferenceChip({ node }: { node: ReferenceChipNode }) {
  const [editor] = useLexicalComposerContext();
  const reference = node.__reference;
  const remove = () => {
    editor.update(() => {
      node.selectPrevious();
      node.remove();
    });
    editor.focus();
  };
  const label = reference.title || reference.url;
  return (
    <span className="composer-chip composer-chip-reference" title={`${label}\n${reference.url}`}>
      <PanelIcon name="page" />
      <span className="composer-chip-label" role="img" aria-label={`引用页面 ${label}`}>{label}</span>
      <button
        type="button"
        className="composer-chip-remove"
        aria-label={`移除对 ${label} 的引用`}
        title={`移除对 ${label} 的引用`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={remove}
      >
        <PanelIcon name="close" />
      </button>
    </span>
  );
}

/** Decorates an image chip in the draft: paperclip, file name, Remove control and a hover preview. */
function DraftChip({ node }: { node: ImageChipNode }) {
  const [editor] = useLexicalComposerContext();
  const image = node.__image;
  const remove = () => {
    editor.update(() => {
      node.selectPrevious();
      node.remove();
    });
    editor.focus();
  };
  return <ImageChip name={image.name} src={image.dataUrl} preview="square" thumbnail={false} onRemove={remove} />;
}

/** The text form of the draft: typed text, new lines, each pasted image as `@name` where it sits, and
 * each selection quote as its excerpt in quotes. The shell keeps it with the task so a replay can
 * put the chips back among the words. */
export function segmentsMarkup(segments: ComposerSegment[]): string {
  return segments.map((segment) => (segment.type === "text" ? segment.text : segment.type === "linebreak" ? "\n" : segment.type === "image" ? `@${segment.image.name}` : segment.type === "reference" ? `@${segment.reference.title || segment.reference.url}` : `“${segment.quote.text}”（选自 ${segment.quote.origin}）`)).join("");
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The draft's structured form for the task record: typed text and line breaks as they are, each
 * reference as an `<oab-reference>` element whose data-* attributes carry the tab and page it names,
 * and each selection quote as one of type `selection`. A replay restores chips from these attributes. */
export function segmentsHtml(segments: ComposerSegment[]): string {
  const reference = (type: "webpage" | "selection", tabId: string | undefined, url: string | undefined, title: string, text: string) => {
    const attributes = [`data-type="${type}"`, `data-tab-id="${escapeHtml(tabId ?? "")}"`, `data-url="${escapeHtml(url ?? "")}"`, `data-title="${escapeHtml(title)}"`].join(" ");
    return `<oab-reference ${attributes}>${escapeHtml(text)}</oab-reference>`;
  };
  const body = segments.map((segment) => {
    if (segment.type === "text") return escapeHtml(segment.text);
    if (segment.type === "linebreak") return "\n";
    if (segment.type === "image") return `<span data-chip-type="image" data-name="${escapeHtml(segment.image.name)}">@${escapeHtml(segment.image.name)}</span>`;
    if (segment.type === "reference") return reference("webpage", segment.reference.tabId, segment.reference.url, segment.reference.title, `@${segment.reference.title || segment.reference.url}`);
    return reference("selection", segment.quote.tabId, segment.quote.url, segment.quote.origin, segment.quote.text);
  }).join("");
  return `<p>${body}</p>`;
}

// ---------------------------------------------------------------- reading and writing content

function readValue(editorState: EditorState): ComposerValue {
  const segments = readSegments(editorState);
  return {
    text: segments.flatMap((segment) => (segment.type === "text" ? [segment.text] : segment.type === "linebreak" ? ["\n"] : segment.type === "quote" ? [segment.quote.text] : segment.type === "reference" ? [`@${segment.reference.title || segment.reference.url}`] : [])).join(""),
    images: segments.flatMap((segment) => (segment.type === "image" ? [segment.image] : [])),
  };
}

/** The editor content in order. Plain text keeps one paragraph; Shift+Enter is a line break inside it. */
function readSegments(editorState: EditorState): ComposerSegment[] {
  return editorState.read(() => {
    const segments: ComposerSegment[] = [];
    for (const paragraph of $getRoot().getChildren()) {
      if (!$isElementNode(paragraph)) continue;
      const before = segments.length;
      for (const child of paragraph.getChildren()) {
        if ($isTextNode(child)) segments.push({ type: "text", text: child.getTextContent() });
        else if ($isLineBreakNode(child)) segments.push({ type: "linebreak" });
        else if (child instanceof ImageChipNode) segments.push({ type: "image", image: child.__image });
        else if (child instanceof QuoteChipNode) segments.push({ type: "quote", quote: child.__quote });
        else if (child instanceof ReferenceChipNode) segments.push({ type: "reference", reference: child.__reference });
      }
      // A line break only separates content: a paragraph that holds nothing else (a new or cleared
      // editor) is empty text, not one new line per break node.
      if (segments.slice(before).every((segment) => segment.type === "linebreak")) segments.length = before;
      if (segments.length > before && before) segments.splice(before, 0, { type: "linebreak" });
    }
    return segments;
  });
}

function $writeSegments(segments: ComposerSegment[]) {
  const paragraph = new ParagraphNode();
  // A new line in text is a line break node, as Shift+Enter makes one; it never sits inside a text node.
  const appendText = (text: string) => {
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      if (index) paragraph.append(new LineBreakNode());
      if (line) paragraph.append(new TextNode(line));
    });
  };
  for (const segment of segments) {
    if (segment.type === "text") appendText(segment.text);
    else if (segment.type === "linebreak") paragraph.append(new LineBreakNode());
    else if (segment.type === "image") paragraph.append($createImageChipNode(segment.image));
    else if (segment.type === "reference") paragraph.append($createReferenceChipNode(segment.reference));
    else paragraph.append($createQuoteChipNode(segment.quote));
  }
  const root = $getRoot();
  root.clear();
  root.append(paragraph);
  // An empty element-point selection is enough to focus and edit an empty paragraph. A placeholder
  // LineBreakNode would remain after real input and become an unintended trailing empty line.
  root.selectEnd();
}

function $isCaretAtEnd(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
  const last = $getRoot().getLastDescendant();
  if (!last) return false;
  const { anchor } = selection;
  // The caret sits at a text offset, at the far edge (1) of a chip or line break, or, after either
  // of those, on their paragraph with an offset past its last child.
  if (anchor.getNode() === last) return anchor.offset === ($isTextNode(last) ? last.getTextContentSize() : 1);
  const parent = last.getParent();
  return parent !== null && anchor.getNode() === parent && anchor.offset === parent.getChildrenSize();
}

function sameImages(a: ComposerImage[], b: ComposerImage[]): boolean {
  return a.length === b.length && a.every((image, index) => {
    const other = b[index];
    return other !== undefined && image.id === other.id && image.mimeType === other.mimeType && image.dataUrl === other.dataUrl;
  });
}

let nextImageId = 1;
let liveQuoteId = 0;

/** The editor's live quote chip, if any: the one mirroring the page's current selection (F1). */
function findLiveQuoteNode(editor: LexicalEditor): QuoteChipNode | null {
  let found: QuoteChipNode | null = null;
  editor.getEditorState().read(() => {
    const root = $getRoot();
    for (const paragraph of root.getChildren()) {
      if (!$isElementNode(paragraph)) continue;
      for (const child of paragraph.getChildren()) {
        if (child instanceof QuoteChipNode && child.__quote.live) {
          found = child;
          return;
        }
      }
    }
  });
  return found;
}

/** Removes a chip together with the space that follows it, so replacing one leaves no gap. */
function removeChip(node: QuoteChipNode): void {
  const next = node.getNextSibling();
  if (next && $isTextNode(next) && next.getTextContent().startsWith(" ")) {
    const rest = next.getTextContent().slice(1);
    if (rest === "") next.remove();
    else next.setTextContent(rest);
  }
  node.remove();
}

/** Appends a quote chip at the end when the editor has no caret (the panel is not focused). */
function rootAppendQuote(quote: ComposerQuote): void {
  const root = $getRoot();
  const last = root.getLastChild();
  if ($isElementNode(last)) {
    last.append($createQuoteChipNode(quote));
  } else {
    const paragraph = new ParagraphNode();
    paragraph.append($createQuoteChipNode(quote));
    root.append(paragraph);
  }
  root.selectEnd();
}

/** Appends a tab reference chip at the end when the editor has no caret. */
function rootAppendReference(reference: ComposerReference): void {
  const root = $getRoot();
  const last = root.getLastChild();
  if ($isElementNode(last)) {
    last.append($createReferenceChipNode(reference));
  } else {
    const paragraph = new ParagraphNode();
    paragraph.append($createReferenceChipNode(reference));
    root.append(paragraph);
  }
  root.selectEnd();
}

// ---------------------------------------------------------------- plugins

/** All editor behaviour that is not Lexical's own: Enter submits, images paste as chips, Tab leaves
 * the editor, and the draft is reported to the panel. */
function Editor({ props, handleRef }: { props: ComposerProps; handleRef: Ref<ComposerHandle> }) {
  const [editor] = useLexicalComposerContext();
  const [empty, setEmpty] = useState(true);
  const lastReported = useRef<ComposerValue>({ text: "", images: [] });
  // Commands are registered once; the callbacks are read through a ref so they stay current.
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  });

  useImperativeHandle(handleRef, () => ({
    focus: (options) => {
      // Lexical's own focus does not take scroll options; the root element does, so it goes first.
      editor.getRootElement()?.focus({ preventScroll: options?.preventScroll });
      editor.focus();
    },
    // Clearing is the shell's own act (a sent prompt), so it leaves no undo entry that would bring
    // the sent draft back.
    clear: () => {
      editor.update(() => $writeSegments([]));
      editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
    },
    setText: (text) => editor.update(() => {
      const images = readSegments(editor.getEditorState()).filter((segment): segment is Extract<ComposerSegment, { type: "image" }> => segment.type === "image");
      $writeSegments([{ type: "text", text }, ...images]);
    }),
    getValue: () => readValue(editor.getEditorState()),
    snapshot: () => readSegments(editor.getEditorState()),
    // A restored draft is the shell's doing, like a clear: it leaves no undo entry.
    restore: (segments) => {
      editor.update(() => $writeSegments(segments));
      editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
    },
    insertImages: (images) => {
      insert(editor, images);
    },
    insertReference: (reference) => {
      editor.update(() => {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertNodes([$createReferenceChipNode(reference)]);
        else rootAppendReference(reference);
      });
      editor.focus();
    },
    updateLiveQuote: (origin, text, url, tabId) => {
      let changed = false;
      editor.update(() => {
        const live = findLiveQuoteNode(editor);
        if (text === null) {
          // Selection cleared: the live chip goes with it, nothing replaces it.
          if (live) removeChip(live);
          changed = live !== null;
          return;
        }
        const clipped = text.length > MAX_QUOTE_CHARS ? `${text.slice(0, MAX_QUOTE_CHARS)}…` : text;
        if (live && live.__quote.text === clipped && live.__quote.origin === origin) return;
        if (live) removeChip(live);
        const quote: ComposerQuote = { id: ++liveQuoteId, origin, text: clipped, live: true, ...(url ? { url } : {}), ...(tabId ? { tabId } : {}) };
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertNodes([$createQuoteChipNode(quote)]);
        else rootAppendQuote(quote);
        changed = true;
      });
      return changed;
    },
  }), [editor]);

  useEffect(() => mergeRegister(
    editor.registerUpdateListener(({ editorState }) => {
      const value = readValue(editorState);
      setEmpty(value.text === "" && value.images.length === 0);
      const last = lastReported.current;
      if (last.text === value.text && sameImages(last.images, value.images)) return;
      lastReported.current = value;
      propsRef.current.onChange(value);
    }),
    editor.registerCommand(KEY_ENTER_COMMAND, (event) => {
      if (event === null || event.shiftKey || isComposing(event)) return false;
      event.preventDefault();
      if (!event.repeat) propsRef.current.onEnter(event);
      return true;
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
      if (isComposing(event)) return false;
      const { onKeyDown } = propsRef.current;
      if (!onKeyDown) return false;
      return onKeyDown(event, {
        isEmpty: lastReported.current.text === "" && lastReported.current.images.length === 0,
        isAtEnd: editor.getEditorState().read($isCaretAtEnd),
      });
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(PASTE_COMMAND, (event: PasteCommandType) => {
      const files = Array.from(event instanceof ClipboardEvent ? event.clipboardData?.items ?? [] : [])
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      // A paste without images stays with the editor, which inserts the text.
      if (!files.length) return false;
      event.preventDefault();
      void insertImages(editor, files, propsRef.current);
      return true;
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(FOCUS_COMMAND, () => {
      propsRef.current.onFocus();
      return false;
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(BLUR_COMMAND, () => {
      propsRef.current.onBlur();
      return false;
    }, COMMAND_PRIORITY_HIGH),
    // Tab moves focus like it does in a plain text field; Lexical would otherwise insert a tab.
    editor.registerRootListener((root) => {
      if (!root) return;
      const release = (event: KeyboardEvent) => {
        if (event.key === "Tab") event.stopImmediatePropagation();
      };
      root.addEventListener("keydown", release, { capture: true });
      // Lexical already keeps its selection in sync with IME compositions; the panel only needs to
      // know that one is under way, to hold suggestions back until it ends.
      const start = () => propsRef.current.onCompositionStart();
      const end = () => propsRef.current.onCompositionEnd();
      root.addEventListener("compositionstart", start);
      root.addEventListener("compositionend", end);
      return () => {
        root.removeEventListener("keydown", release, { capture: true });
        root.removeEventListener("compositionstart", start);
        root.removeEventListener("compositionend", end);
      };
    }),
  ), [editor]);

  return (
    <>
      <PlainTextPlugin
        contentEditable={<ContentEditable className="composer-editor" aria-label="输入任务" aria-keyshortcuts={props.ariaKeyshortcuts} aria-multiline="true" spellCheck={false} />}
        ErrorBoundary={ComposerErrorBoundary}
      />
      <HistoryPlugin />
      {empty && <span className="composer-placeholder" aria-hidden="true">{props.placeholder}</span>}
    </>
  );
}

/** Reads the pasted bitmaps and inserts each as a chip at the caret, within the image limit. */
async function insertImages(editor: LexicalEditor, files: File[], props: ComposerProps) {
  const sized = files.filter((file) => {
    const fits = file.size <= MAX_IMAGE_BYTES;
    if (!fits) props.onTooLarge(MAX_IMAGE_BYTES / 1024 / 1024);
    return fits;
  });
  try {
    const images = await Promise.all(sized.map(async (file) => ({
      id: nextImageId++,
      name: file.name || "image.png",
      mimeType: file.type,
      dataUrl: await readDataUrl(file),
    })));
    const inserted = insert(editor, images);
    // `null` means the editor had no caret to insert at: the paste is dropped, not cut by the limit.
    if (inserted === null) props.onDropped(images.length);
    else if (images.length > inserted) props.onOverflow(images.length - inserted);
  } catch {
    props.onReadFailure();
  }
}

/** Inserts chips at the caret without exceeding the limit. Returns how many were inserted, or
 * `null` when the editor has no text selection to insert at. */
function insert(editor: LexicalEditor, images: ComposerImage[]): number | null {
  let inserted: number | null = null;
  editor.update(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return;
    const present = readSegments(editor.getEditorState()).filter((segment) => segment.type === "image").length;
    const accepted = images.slice(0, Math.max(0, MAX_PASTE_IMAGES - present));
    if (accepted.length) selection.insertNodes(accepted.map($createImageChipNode));
    inserted = accepted.length;
  });
  return inserted;
}

// ---------------------------------------------------------------- component

/** Chips render through React portals inside the editor; a failing chip must not take the panel down. */
function ComposerErrorBoundary({ children }: { onError: (error: Error) => void; children?: ReactNode }) {
  return children;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  return (
    <div className="composer">
      <LexicalComposer initialConfig={{ namespace: "oab-composer", nodes: [ImageChipNode, QuoteChipNode, ReferenceChipNode], editable: true, onError: (error) => { throw error; } }}>
        <Editor props={props} handleRef={ref} />
      </LexicalComposer>
    </div>
  );
});
