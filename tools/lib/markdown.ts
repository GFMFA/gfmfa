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

const COMMENT_END = /--!?>/;

type HtmlElement = DefaultTreeAdapterMap["element"];

function indexHtml(node: HtmlElement, line: number, { anchors, links }: MarkdownIndex) {
  for (const { name, value } of node.attrs) {
    if (name === "id" || (name === "name" && node.tagName === "a")) anchors.add(value);
    if ((node.tagName === "a" && name === "href") || (node.tagName === "img" && name === "src")) {
      const start = node.sourceCodeLocation?.attrs?.[name]?.startLine ?? 1;
      const url = value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
      links.push({ line: line + start - 1, url });
    }
  }
}

export type MarkdownVisitor = BuildVisitor<ReturnType<typeof parseMarkdown>>;

type MarkdownParent = Parameters<MarkdownVisitor>[2];

export function visitMarkdown(
  source: string,
  visitor: MarkdownVisitor,
  options: {
    inlineCommentPlaceholders?: boolean;
    onHtmlText?: (text: string, line: number) => void;
    onHtmlElement?: (element: HtmlElement, line: number, parent: MarkdownParent) => void;
  } = {},
) {
  // A block boundary can split comments and raw-text elements across Markdown nodes.
  let hiddenUntil: RegExp | undefined;
  function readHtml(html: string, line: number, parent: MarkdownParent) {
    const fragment = parseFragment(html, {
      sourceCodeLocationInfo: true,
      onParseError(error) {
        if (error.code === "eof-in-comment") hiddenUntil = COMMENT_END;
      },
    });
    const pending = [...fragment.childNodes];
    for (const node of pending) {
      if (node.nodeName === "#text" && "value" in node) {
        options.onHtmlText?.(node.value, line + (node.sourceCodeLocation?.startLine ?? 1) - 1);
        continue;
      }
      if (!("attrs" in node)) continue;
      options.onHtmlElement?.(node, line, parent);
      if (node.tagName === "script" || node.tagName === "style") {
        if (options.onHtmlText && !node.sourceCodeLocation?.endTag) {
          hiddenUntil = node.tagName === "script" ? /<\/script\s*>/i : /<\/style\s*>/i;
        }
        continue;
      }
      pending.push(...node.childNodes);
    }
  }

  // An inline comment interrupted by a paragraph break starts in a text node.
  function visibleText(raw: string, value: string, line: number, parent: MarkdownParent) {
    const start = raw.indexOf("<!--");
    if (start < 0 || raw[start - 1] === "\\") return value;
    readHtml(raw.slice(start), line, parent);
    return hiddenUntil ? value.slice(0, value.indexOf("<!--")) : value;
  }

  visit(parseMarkdown(source), (node, index, parent) => {
    const line = node.position?.start.line ?? 1;
    if (hiddenUntil) {
      // Decoded Markdown text can contain a literal "</script>" from HTML entities.
      if (node.type !== "html" && !(hiddenUntil === COMMENT_END && node.type === "text")) return;
      const end = hiddenUntil.exec(node.value);
      if (!end) return;
      const prefix = node.value.slice(0, end.index + end[0].length);
      hiddenUntil = undefined;
      const rest = node.value.slice(prefix.length);
      if (node.type === "html") return readHtml(rest, line + prefix.split("\n").length - 1, parent);
      if (!rest) return;
      node = { ...node, value: rest };
    }
    if (node.type === "html") return readHtml(node.value, line, parent);
    if (options.inlineCommentPlaceholders && node.type === "text" && node.value.includes("<!--")) {
      const raw = source.slice(node.position?.start.offset, node.position?.end.offset);
      node = { ...node, value: visibleText(raw, node.value, line, parent) };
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
    { onHtmlElement: (element, line) => indexHtml(element, line, index) },
  );
  return index;
}
