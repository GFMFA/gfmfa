import GithubSlugger from "github-slugger";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFootnoteFromMarkdown } from "mdast-util-gfm-footnote";
import { toString as headingText } from "mdast-util-to-string";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { parseFragment } from "parse5";
import { visit } from "unist-util-visit";

export function parseMarkdown(source: string) {
  return fromMarkdown(source, {
    extensions: [gfmFootnote()],
    mdastExtensions: [gfmFootnoteFromMarkdown()],
  });
}

interface MarkdownIndex {
  anchors: Set<string>;
  links: { line: number; url: string }[];
}

function indexHtml(html: string, line: number, { anchors, links }: MarkdownIndex): void {
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  const pending = [...fragment.childNodes];
  for (const node of pending) {
    if (!("attrs" in node)) continue;
    for (const { name, value } of node.attrs) {
      if (name === "id" || (name === "name" && node.tagName === "a")) anchors.add(value);
      if ((node.tagName === "a" && name === "href") || (node.tagName === "img" && name === "src")) {
        const start = node.sourceCodeLocation?.attrs?.[name]?.startLine ?? 1;
        links.push({ line: line + start - 1, url: value });
      }
    }
    pending.push(...node.childNodes);
  }
}

export function indexMarkdown(source: string): MarkdownIndex {
  const index: MarkdownIndex = { anchors: new Set(), links: [] };
  const slugger = new GithubSlugger();
  visit(parseMarkdown(source), (node) => {
    const line = node.position?.start.line ?? 1;
    switch (node.type) {
      case "heading":
        index.anchors.add(slugger.slug(headingText(node, { includeHtml: false })));
        break;
      case "html":
        indexHtml(node.value, line, index);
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
