import GithubSlugger from "github-slugger";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFootnoteFromMarkdown } from "mdast-util-gfm-footnote";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { toString as mdastText } from "mdast-util-to-string";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { gfmTable } from "micromark-extension-gfm-table";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";

const COMMENT_END_RE = /--!?>/g;

function parseMarkdown(source: string) {
  return fromMarkdown(source, {
    extensions: [gfmFootnote(), gfmTable()],
    mdastExtensions: [gfmFootnoteFromMarkdown(), gfmTableFromMarkdown()],
  });
}

interface MarkdownPosition {
  readonly start: { readonly line: number; readonly column: number; readonly offset?: number };
  readonly end: { readonly line: number; readonly column: number; readonly offset?: number };
}

interface BaseMarkdownNode {
  readonly type: string;
  readonly position?: MarkdownPosition;
}

export interface HeadingNode extends BaseMarkdownNode {
  readonly type: "heading";
  readonly depth: 1 | 2 | 3 | 4 | 5 | 6;
  readonly children: readonly MarkdownNode[];
}

export type MarkdownNode =
  | HeadingNode
  | (BaseMarkdownNode & {
      readonly type: "html" | "text" | "code" | "inlineCode";
      readonly value: string;
    })
  | (BaseMarkdownNode & { readonly type: "image" | "link" | "definition"; readonly url: string })
  | (BaseMarkdownNode & { readonly type: "imageReference"; readonly identifier: string })
  | (BaseMarkdownNode & {
      readonly type: "strong" | "table";
      readonly children: readonly MarkdownNode[];
    })
  | (BaseMarkdownNode & {
      readonly type:
        | "root"
        | "paragraph"
        | "blockquote"
        | "list"
        | "listItem"
        | "tableRow"
        | "tableCell"
        | "emphasis"
        | "delete"
        | "footnoteDefinition"
        | "footnoteReference"
        | "thematicBreak"
        | "break"
        | "linkReference"
        | "yaml"
        | "toml";
      readonly children?: readonly MarkdownNode[];
    });

export interface MarkdownLink {
  readonly line: number;
  readonly url: string;
}

export interface IndexedMarkdownDocument {
  readonly anchors: ReadonlySet<string>;
  readonly links: readonly MarkdownLink[];
}

function* walk(node: MarkdownNode): Generator<MarkdownNode> {
  yield node;
  if ("children" in node && node.children) {
    for (const child of node.children) yield* walk(child);
  }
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

function commentContinuation(
  tree: MarkdownNode,
  source: string,
  cursor: number,
): number | undefined {
  for (const node of walk(tree)) {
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
  let tree = parseMarkdown(visible) as unknown as MarkdownNode;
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
    tree = parseMarkdown(visible) as unknown as MarkdownNode;
  }
  return { source: visible, nodes: walk(tree) };
}

export function markdownNodes(source: string): Iterable<MarkdownNode> {
  return markdownDocument(source).nodes;
}

export function headingText(node: HeadingNode): string {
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
          url: value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ""),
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
  for (const node of markdownNodes(source)) {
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
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      links.push({ line, url: node.url.trim() });
    }
  }
  return { anchors, links };
}
