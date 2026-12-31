import { marked, type Token, type Tokens } from "marked";
import { baseKeymap, setBlockType, splitBlockAs, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { type Mark, type NodeSpec, type Node as PMNode, Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import type { Inline, Prose, ProseLine } from "../content.ts";
import "prosemirror-view/style/prosemirror.css";

type Format = "bold" | "italic" | "strike" | "code";
function line(tag: string): NodeSpec {
  return { group: "block", content: "inline*", toDOM: () => [tag, 0], parseDOM: [{ tag }] };
}
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: line("p"),
    heading: {
      ...line("h2"),
      attrs: { level: { default: 2 } },
      toDOM: (n) => [`h${n.attrs.level}`, 0],
    },
    quote: line("blockquote"),
    bullet: { ...line("li"), toDOM: () => ["p", { class: "bullet" }, 0] },
    ordered: { ...line("li"), toDOM: () => ["p", { class: "ordered" }, 0] },
    codeBlock: { ...line("pre"), code: true, defining: true, marks: "", content: "text*" },
    check: {
      group: "block",
      content: "text*",
      marks: "",
      attrs: { checked: { default: false } },
      toDOM: (n) => ["p", { class: n.attrs.checked ? "task checked" : "task" }, 0],
    },
    table: {
      group: "block",
      content: "row+",
      isolating: true,
      attrs: { align: { default: [] } },
      toDOM: () => ["table", ["tbody", 0]],
    },
    row: { content: "cell+", toDOM: () => ["tr", 0] },
    cell: { content: "inline*", isolating: true, toDOM: () => ["td", 0] },
    token: {
      inline: true,
      atom: true,
      group: "inline",
      attrs: { item: {}, label: {} },
      toDOM: (n) => ["span", { class: "semantic", contenteditable: "false" }, n.attrs.label],
    },
    text: { group: "inline" },
  },
  marks: {
    bold: { toDOM: () => ["strong", 0], parseDOM: [{ tag: "strong" }, { tag: "b" }] },
    italic: { toDOM: () => ["em", 0], parseDOM: [{ tag: "em" }, { tag: "i" }] },
    strike: { toDOM: () => ["s", 0], parseDOM: [{ tag: "s" }, { tag: "del" }] },
    code: { toDOM: () => ["code", 0], parseDOM: [{ tag: "code" }], code: true },
  },
});

function styled(expression: RegExp, format: Format) {
  return new InputRule(expression, (state, match, start, end) => {
    if (match[1].includes("\ufffc")) return null;
    const mark = schema.marks[format];
    const tr = state.tr.insertText(match[1], start, end);
    return tr.addMark(start, start + match[1].length, mark.create()).removeStoredMark(mark);
  });
}

// Checklists and code contain plain text only. Converting one paragraph
// must never silently discard a mention, link or citation in that paragraph.
function containsTargets({ doc, selection: { from, to } }: EditorState) {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (!node.isTextblock) return !found;
    found ||= node.children.some((child) => child.type === schema.nodes.token);
    return false;
  });
  return found;
}

function plainLine(pattern: RegExp, kind: "check" | "codeBlock") {
  return new InputRule(pattern, (state, match, start, end) => {
    if (containsTargets(state) || state.selection.$from.parent.type === schema.nodes.cell)
      return null;
    const attrs = kind === "check" ? { checked: match[1] !== " " } : null;
    return state.tr.delete(start, end).setBlockType(start, start, schema.nodes[kind], attrs);
  });
}
const shortcuts = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,6})\s$/, schema.nodes.heading, (m: RegExpMatchArray) => ({
      level: m[1].length,
    })),
    textblockTypeInputRule(/^>\s$/, schema.nodes.quote),
    textblockTypeInputRule(/^[-*+]\s$/, schema.nodes.bullet),
    textblockTypeInputRule(/^\d+\.\s$/, schema.nodes.ordered),
    plainLine(/^\[([xX ])\]\s$/, "check"),
    plainLine(/^`{3}$/, "codeBlock"),
    styled(/\*\*([^*]+)\*\*$/, "bold"),
    styled(/_([^_]+)_$/, "italic"),
    styled(/~~([^~]+)~~$/, "strike"),
    styled(/`([^`]+)`$/, "code"),
  ],
});

function cellText(tokens: Token[], marks: Mark[] = []): PMNode[] {
  return tokens.flatMap((token): PMNode[] => {
    const kind =
      token.type === "strong"
        ? "bold"
        : token.type === "em"
          ? "italic"
          : token.type === "del"
            ? "strike"
            : null;
    if (kind && "tokens" in token && token.tokens)
      return cellText(token.tokens, marks.concat(schema.mark(kind)));
    if (token.type === "codespan")
      return [schema.text(token.text, marks.concat(schema.mark("code")))];
    const text = token.type === "text" ? token.text : token.raw;
    return text ? [schema.text(text, marks)] : [];
  });
}

function pasteTable(view: EditorView, event: ClipboardEvent) {
  const raw = event.clipboardData?.getData("text/plain");
  if (!raw?.includes("|") || !raw.includes("-") || raw.length > 1_000_000) return false;
  const tokens = marked.lexer(raw.trim(), { gfm: true });
  if (tokens.length !== 1 || tokens[0].type !== "table") return false;
  const table = tokens[0] as Tokens.Table;
  const rows = [table.header, ...table.rows].map((row) =>
    schema.node(
      "row",
      null,
      row.map((cell) => schema.node("cell", null, cellText(cell.tokens))),
    ),
  );
  event.preventDefault();
  view.dispatch(
    view.state.tr
      .replaceSelectionWith(schema.node("table", { align: table.align }, rows))
      .scrollIntoView(),
  );
  return true;
}

function nodes(items: Inline[]): PMNode[] {
  return items.flatMap((item) => {
    if (item.kind !== "text")
      return [
        schema.node("token", {
          item,
          label: item.kind === "web" ? item.label : "正在读取",
        }),
      ];
    if (!item.text) return [];
    return [
      schema.text(
        item.text,
        item.marks?.map((mark) => schema.mark(mark)),
      ),
    ];
  });
}

function toNode(line: ProseLine): PMNode {
  if (line.kind === "table") {
    const rows = line.rows.map((cells) =>
      schema.node(
        "row",
        null,
        cells.map((c) => schema.node("cell", null, nodes(c))),
      ),
    );
    return schema.node("table", { align: line.align ?? [] }, rows);
  }
  if ("text" in line)
    return schema.node(
      line.kind === "code" ? "codeBlock" : "check",
      line.kind === "check" ? { checked: line.checked } : null,
      line.text ? schema.text(line.text) : undefined,
    );
  return schema.node(
    line.kind,
    line.kind === "heading" ? { level: line.level } : null,
    nodes(line.content),
  );
}

export function createEditor(
  host: HTMLElement,
  initial: Prose | undefined,
  changed: () => void,
  trigger: (key: "@" | "#" | "") => void,
  selection: (view: EditorView) => void,
  doc = initial?.data.length ? schema.node("doc", null, initial.data.map(toNode)) : undefined,
) {
  const state = EditorState.create({
    schema,
    doc,
    plugins: [
      history(),
      shortcuts,
      keymap({
        "Mod-z": undo,
        "Mod-y": redo,
        "Shift-Mod-z": redo,
        Backspace: undoInputRule,
        Enter(state, dispatch) {
          const { parent } = state.selection.$from;
          if (!["bullet", "ordered", "check"].includes(parent.type.name)) return false;
          if (!parent.content.size) return setBlockType(schema.nodes.paragraph)(state, dispatch);
          return splitBlockAs((node) => ({ type: node.type }))(state, dispatch);
        },
        "Mod-b": toggleMark(schema.marks.bold),
        "Mod-i": toggleMark(schema.marks.italic),
        "Mod-`": toggleMark(schema.marks.code),
      }),
      keymap(baseKeymap),
    ],
  });
  return new EditorView(host, {
    state,
    scrollThreshold: { top: 56, bottom: 12, left: 0, right: 0 },
    scrollMargin: { top: 64, bottom: 20, left: 0, right: 0 },
    dispatchTransaction(this: EditorView, transaction) {
      this.updateState(this.state.apply(transaction));
      selection(this);
      if (transaction.docChanged && transaction.getMeta("addToHistory") !== false) changed();
    },
    handleTextInput(view, from, _to, text) {
      const node = view.state.doc.resolve(from);
      if (plainTextOnly(node.parent.type.name)) return false;
      if (
        text === "@" &&
        (!node.parentOffset || !/[A-Za-z0-9]/.test(node.nodeBefore?.text?.at(-1) ?? ""))
      ) {
        trigger(text);
        return true;
      }
      if (node.nodeBefore?.text?.endsWith("#")) trigger("");
      else if (text === "#") trigger(text);
      return false;
    },
    handleDOMEvents: {
      paste: pasteTable,
      // Leave the native dialog's Escape action intact. ProseMirror otherwise consumes it.
      keydown: (_view, event) => event.key === "Escape" && !event.isComposing,
    },
    attributes: { role: "textbox", "aria-label": "正文", "aria-multiline": "true" },
  });
}

export function insert(view: EditorView, item: Inline, label: string, hash = false) {
  const { state } = view;
  const tr = state.tr;
  const start = state.selection.from;
  if (hash && start > 0 && state.doc.textBetween(start - 1, start) === "#")
    tr.delete(start - 1, start);
  view.dispatch(tr.replaceSelectionWith(schema.node("token", { item, label })).scrollIntoView());
  view.focus();
}

export function tokens(view: EditorView) {
  const items: {
    position: number;
    item: Exclude<Inline, { kind: "text" | "web" }>;
    label: string;
  }[] = [];
  view.state.doc.descendants((node, position) => {
    if (node.type.name === "token" && node.attrs.item.kind !== "web") {
      items.push({ position, item: node.attrs.item, label: node.attrs.label });
    }
  });
  return items;
}

export function relabel(
  view: EditorView,
  names: Map<string, string>,
  numbers: Map<string, string>,
) {
  const tr = view.state.tr;
  for (const token of tokens(view)) {
    const { item, position } = token;
    // Tokens inserted since the request already carry their picker label.
    const label = item.kind === "mention" ? names.get(item.member) : numbers.get(item.entry);
    if (label !== undefined && label !== token.label)
      tr.setNodeMarkup(position, undefined, { item, label });
  }
  if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
}

export function blankParagraph(doc: PMNode) {
  return (
    doc.childCount === 1 &&
    doc.firstChild?.type === schema.nodes.paragraph &&
    doc.firstChild.content.size === 0
  );
}

export function plainTextOnly(block: string) {
  return block === "check" || block === "codeBlock";
}

function blockStyle({ doc, selection: { from, to, $from, $to } }: EditorState) {
  if ($from.parent.isTextblock && $from.sameParent($to)) return $from.parent.type.name;
  let block: string | undefined;
  doc.nodesBetween(from, to, (node) => {
    if (!node.isTextblock) return;
    block ??= node.type.name;
    if (block !== node.type.name) block = "";
    return false;
  });
  return block ?? "";
}

export function activeStyles({ state }: EditorView) {
  const { from, to, empty, $from } = state.selection;
  const names = Object.values(schema.marks)
    .filter((mark) =>
      empty
        ? mark.isInSet(state.storedMarks ?? $from.marks())
        : state.doc.rangeHasMark(from, to, mark),
    )
    .map((mark) => mark.name);
  return { block: blockStyle(state), marks: names, hasTargets: containsTargets(state) };
}

export type EditorStyles = ReturnType<typeof activeStyles>;

export function format(view: EditorView, style: string) {
  if (plainTextOnly(style) && containsTargets(view.state)) return;
  if (blockStyle(view.state) === style) style = "paragraph";
  const mark = schema.marks[style];
  const command = mark ? toggleMark(mark) : setBlockType(schema.nodes[style]);
  command(view.state, view.dispatch);
  view.focus();
}

function content(row: PMNode): Inline[] {
  const items: Inline[] = [];
  row.forEach((child) => {
    if (child.type.name === "token") {
      items.push(child.attrs.item);
      return;
    }
    const marks = child.marks.map((mark) => mark.type.name as Format);
    items.push({ kind: "text", text: child.textContent, marks: marks.length ? marks : undefined });
  });
  return items;
}

function lineData(row: PMNode): ProseLine {
  const kind = row.type.name;
  if (kind === "codeBlock") return { kind: "code", text: row.textContent };
  if (kind === "check") return { kind, text: row.textContent, checked: row.attrs.checked };
  if (kind === "heading") return { kind, level: row.attrs.level, content: content(row) };
  if (kind === "table")
    return {
      kind,
      align: row.attrs.align,
      rows: row.children.map((tr) => tr.children.map(content)),
    };
  return {
    kind: kind === "quote" || kind === "bullet" || kind === "ordered" ? kind : "paragraph",
    content: content(row),
  };
}

// A file is a sibling of prose. Keep a selection intact and insert after it.
// A table is indivisible, even when the caret is inside a cell.
export function splitAtCaret(view: EditorView) {
  const {
    doc,
    selection: { $to },
    tr,
  } = view.state;
  const at =
    $to.depth > 1
      ? $to.after(1)
      : !$to.parentOffset
        ? $to.before(1)
        : $to.parentOffset === $to.parent.content.size
          ? $to.after(1)
          : $to.pos;
  if (!at) return "before";
  if (at === doc.content.size) return "after";
  const following = doc.cut(at);
  view.dispatch(tr.delete(at, doc.content.size).setMeta("addToHistory", false));
  return { doc: following, data: following.children.map(lineData) };
}

export function readEditor(view: EditorView, id: string): Prose {
  const data = view.state.doc.children.map(lineData);
  return { id, schemaVersion: 1, type: "prose", data };
}

export function copyText(view: EditorView) {
  const doc = view.state.doc;
  return doc.textBetween(0, doc.content.size, "\n", (node) => {
    const { item, label } = node.attrs;
    return item?.kind === "web" && item.url !== label ? `${label} ${item.url}` : (label ?? "");
  });
}
