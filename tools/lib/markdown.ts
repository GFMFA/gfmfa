import GithubSlugger from "github-slugger";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFootnoteFromMarkdown } from "mdast-util-gfm-footnote";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { toString as headingText } from "mdast-util-to-string";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { gfmTable } from "micromark-extension-gfm-table";
import { type DefaultTreeAdapterMap, parseFragment } from "parse5";
import { type BuildVisitor, visit } from "unist-util-visit";

export function parseMarkdown(source: string) {
  return fromMarkdown(source, {
    extensions: [gfmFootnote(), gfmTable()],
    mdastExtensions: [gfmFootnoteFromMarkdown(), gfmTableFromMarkdown()],
  });
}

interface MarkdownIndex {
  anchors: Set<string>;
  links: { line: number; url: string }[];
}

type HtmlFragment = DefaultTreeAdapterMap["documentFragment"];

function indexHtml(fragment: HtmlFragment, line: number, { anchors, links }: MarkdownIndex) {
  const pending = [...fragment.childNodes];
  for (const node of pending) {
    if (!("attrs" in node)) continue;
    for (const { name, value } of node.attrs) {
      if (name === "id" || (name === "name" && node.tagName === "a")) anchors.add(value);
      if ((node.tagName === "a" && name === "href") || (node.tagName === "img" && name === "src")) {
        const start = node.sourceCodeLocation?.attrs?.[name]?.startLine ?? 1;
        const url = value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
        links.push({ line: line + start - 1, url });
      }
    }
    pending.push(...node.childNodes);
  }
}

export type MarkdownVisitor = BuildVisitor<ReturnType<typeof parseMarkdown>>;

export function visitMarkdown(
  source: string,
  visitor: MarkdownVisitor,
  options: {
    inlineCommentPlaceholders?: boolean;
    onHtml?: (fragment: HtmlFragment, line: number) => void;
  } = {},
) {
  let commentOpen = false;
  function readHtml(html: string, line: number) {
    const fragment = parseFragment(html, {
      sourceCodeLocationInfo: true,
      onParseError(error) {
        if (error.code === "eof-in-comment") commentOpen = true;
      },
    });
    options.onHtml?.(fragment, line);
  }

  // An inline comment interrupted by a paragraph break starts in a text node.
  function visibleText(raw: string, value: string, line: number) {
    const start = raw.indexOf("<!--");
    if (start < 0 || raw[start - 1] === "\\") return value;
    readHtml(raw.slice(start), line);
    return commentOpen ? value.slice(0, value.indexOf("<!--")) : value;
  }

  visit(parseMarkdown(source), (node, index, parent) => {
    const line = node.position?.start.line ?? 1;
    // A block boundary can split a raw HTML comment into separate Markdown nodes.
    if (commentOpen) {
      if (node.type !== "html" && node.type !== "text") return;
      const end = /--!?>/.exec(node.value);
      if (!end) return;
      const prefix = node.value.slice(0, end.index + end[0].length);
      commentOpen = false;
      const rest = node.value.slice(prefix.length);
      if (node.type === "html") return readHtml(rest, line + prefix.split("\n").length - 1);
      if (!rest) return;
      node = { ...node, value: rest };
    }
    if (node.type === "html") return readHtml(node.value, line);
    if (options.inlineCommentPlaceholders && node.type === "text" && node.value.includes("<!--")) {
      const raw = source.slice(node.position?.start.offset, node.position?.end.offset);
      node = { ...node, value: visibleText(raw, node.value, line) };
    }
    return visitor(node, index, parent);
  });
}

export function indexMarkdown(source: string): MarkdownIndex {
  const index: MarkdownIndex = { anchors: new Set(), links: [] };
  const slugger = new GithubSlugger();
  visitMarkdown(
    source,
    (node) => {
      const line = node.position?.start.line ?? 1;
      switch (node.type) {
        case "heading": {
          const text = headingText(node, { includeHtml: false }).trim();
          if (text) index.anchors.add(slugger.slug(text));
          break;
        }
        case "definition":
        case "image":
        case "link":
          index.links.push({ line, url: node.url });
          break;
      }
    },
    { onHtml: (fragment, line) => indexHtml(fragment, line, index) },
  );
  return index;
}
