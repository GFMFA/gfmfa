import GithubSlugger from "github-slugger";
import type { Heading, Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFootnoteFromMarkdown } from "mdast-util-gfm-footnote";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { toString as mdastText } from "mdast-util-to-string";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { gfmTable } from "micromark-extension-gfm-table";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";

const COMMENT_END_RE = /--!?>/g;
const ASCII_EDGE_SPACE_RE = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g;

function trimAsciiSpace(value: string): string {
  return value.replace(ASCII_EDGE_SPACE_RE, "");
}

export interface MarkdownLink {
  readonly line: number;
  readonly url: string;
  readonly graphEdge: boolean;
}

export interface IndexedMarkdownDocument {
  readonly anchors: ReadonlySet<string>;
  readonly links: readonly MarkdownLink[];
}

export interface MarkdownNodeEntry {
  readonly node: Nodes;
  readonly parent: Nodes | null;
}

function* walkWithParent(node: Nodes, parent: Nodes | null = null): Generator<MarkdownNodeEntry> {
  yield { node, parent };
  if ("children" in node) {
    for (const child of node.children) yield* walkWithParent(child, node);
  }
}

function parseMarkdown(source: string) {
  return fromMarkdown(source, {
    extensions: [gfmFootnote(), gfmTable()],
    mdastExtensions: [gfmFootnoteFromMarkdown(), gfmTableFromMarkdown()],
  });
}

function endsInsideComment(html: string): boolean {
  let open = false;
  parseFragment(html, {
    onParseError(error) {
      if (error.code === "eof-in-comment") open = true;
    },
  });
  return open;
}

function commentContinuation(tree: Nodes, source: string, cursor: number): number | undefined {
  for (const { node } of walkWithParent(tree)) {
    if ((node.type !== "html" && node.type !== "text") || !node.value.includes("<!--")) continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || end <= cursor) continue;
    if (node.type === "html") {
      if (endsInsideComment(node.value)) return end;
      continue;
    }
    // A blank line inside an inline comment leaves its opener in a text node.
    const raw = source.slice(start, end);
    const index = raw.search(/(?<!\\)(?:\\\\)*<!--/);
    if (index >= 0) return start + raw.indexOf("<!--", index);
  }
}

export function markdownDocument(source: string) {
  let visible = source;
  let tree = parseMarkdown(visible);
  let cursor = 0;
  // A blank line can end an HTML block before its comment closes. Reparse after
  // each continuation because a hidden fence can change all subsequent blocks.
  while (cursor < visible.length) {
    const start = commentContinuation(tree, visible, cursor);
    if (start === undefined) break;
    COMMENT_END_RE.lastIndex = start;
    const close = COMMENT_END_RE.exec(visible);
    const end = close ? close.index + close[0].length : visible.length;
    // Keep trailing Markdown off column one without creating indented code.
    const mask = visible.slice(start, end).replace(/[^\r\n]+/g, " ");
    visible = visible.slice(0, start) + mask + visible.slice(end);
    cursor = start + mask.length;
    tree = parseMarkdown(visible);
  }
  return { source: visible, entries: [...walkWithParent(tree)] };
}

export function stripHtmlComments(html: string): string {
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  const spans: Array<[number, number]> = [];
  const stack: DefaultTreeAdapterTypes.ChildNode[] = [...fragment.childNodes];
  for (const child of stack) {
    if (child.nodeName === "#comment" && child.sourceCodeLocation) {
      spans.push([child.sourceCodeLocation.startOffset, child.sourceCodeLocation.endOffset]);
      continue;
    }
    if ("childNodes" in child) {
      stack.push(...child.childNodes);
    }
  }
  if (spans.length === 0) return html;
  spans.sort((a, b) => a[0] - b[0]);
  let out = "";
  let pos = 0;
  for (const [start, end] of spans) {
    if (start < pos) continue;
    out += html.slice(pos, start) + html.slice(start, end).replace(/[^\n]/g, "");
    pos = end;
  }
  return out + html.slice(pos);
}

export function headingText(node: Heading): string {
  return mdastText(node, { includeHtml: false, includeImageAlt: false })
    .replace(/\r\n?|\n/g, " ")
    .trim();
}

function collectHtmlAnchorsAndLinks(
  parent: DefaultTreeAdapterTypes.ParentNode,
  baseLine: number,
  anchors: Set<string>,
  links: MarkdownLink[],
): void {
  for (const child of parent.childNodes) {
    if (!("attrs" in child)) continue;
    for (const { name, value } of child.attrs) {
      if (name === "id" || (child.tagName === "a" && name === "name")) anchors.add(value);
      if (
        (child.tagName === "a" && name === "href") ||
        (child.tagName === "img" && name === "src")
      ) {
        const attrLine = child.sourceCodeLocation?.attrs?.[name]?.startLine ?? 1;
        links.push({
          line: baseLine + attrLine - 1,
          url: trimAsciiSpace(value),
          graphEdge: true,
        });
      }
    }
    collectHtmlAnchorsAndLinks(child, baseLine, anchors, links);
  }
}

export function indexMarkdownDocument(source: string): IndexedMarkdownDocument {
  const slugger = new GithubSlugger();
  const anchors = new Set<string>();
  const links: MarkdownLink[] = [];
  const { entries } = markdownDocument(source);
  const usedDefinitions = new Set<string>();
  for (const { node } of entries) {
    if (node.type === "linkReference" || node.type === "imageReference") {
      usedDefinitions.add(node.identifier.toLowerCase());
    }
  }
  for (const { node } of entries) {
    const line = node.position?.start.line ?? 1;
    if (node.type === "html") {
      collectHtmlAnchorsAndLinks(
        parseFragment(node.value, { sourceCodeLocationInfo: true }),
        line,
        anchors,
        links,
      );
    }
    if (node.type === "heading") {
      const text = headingText(node);
      if (text) anchors.add(slugger.slug(text));
    }
    if (node.type === "link" || node.type === "image") {
      links.push({ line, url: trimAsciiSpace(node.url), graphEdge: true });
    } else if (node.type === "definition") {
      links.push({
        line,
        url: trimAsciiSpace(node.url),
        graphEdge: usedDefinitions.has(node.identifier.toLowerCase()),
      });
    }
  }
  return { anchors, links };
}
