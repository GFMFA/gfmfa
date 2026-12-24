import GithubSlugger from "github-slugger";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFootnoteFromMarkdown } from "mdast-util-gfm-footnote";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { toString as headingText } from "mdast-util-to-string";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { gfmTable } from "micromark-extension-gfm-table";
import { parseFragment } from "parse5";
import { visit } from "unist-util-visit";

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

function indexHtml(html: string, line: number, { anchors, links }: MarkdownIndex): boolean {
  let commentOpen = false;
  const fragment = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError(error) {
      if (error.code === "eof-in-comment") commentOpen = true;
    },
  });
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
  return commentOpen;
}

export function indexMarkdown(source: string): MarkdownIndex {
  const index: MarkdownIndex = { anchors: new Set(), links: [] };
  const slugger = new GithubSlugger();
  let commentOpen = false;
  visit(parseMarkdown(source), (node) => {
    const line = node.position?.start.line ?? 1;
    // A block boundary can split a raw HTML comment into separate Markdown nodes.
    if (commentOpen) {
      if (node.type !== "html" && node.type !== "text") return;
      const end = /--!?>/.exec(node.value);
      if (!end) return;
      const prefix = node.value.slice(0, end.index + end[0].length);
      commentOpen =
        node.type === "html" &&
        indexHtml(node.value.slice(prefix.length), line + prefix.split("\n").length - 1, index);
      return;
    }
    switch (node.type) {
      case "heading": {
        const text = headingText(node, { includeHtml: false }).trim();
        if (text) index.anchors.add(slugger.slug(text));
        break;
      }
      case "html":
        commentOpen = indexHtml(node.value, line, index);
        break;
      case "definition":
      case "image":
      case "link":
        index.links.push({ line, url: node.url });
        break;
    }
  });
  return index;
}
