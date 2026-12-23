import { fromMarkdown } from "mdast-util-from-markdown";

type Person = { id: string; name: string; login?: string | null };
type Meta = { author?: string; assignees?: string[] };
export function strip(body: string): { body: string; meta: Meta } {
  const m = /^<!-- portal:meta (.+?) -->\r?\n<sub>.*<\/sub>\r?\n\r?\n/.exec(body);
  if (m)
    try {
      const meta = JSON.parse(m[1]);
      if (
        meta &&
        typeof meta === "object" &&
        !Array.isArray(meta) &&
        (!("author" in meta) || typeof meta.author === "string") &&
        (!("assignees" in meta) ||
          (Array.isArray(meta.assignees) &&
            meta.assignees.every((v: unknown) => typeof v === "string")))
      )
        return { body: body.slice(m[0].length), meta };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  return { body, meta: {} };
}
function label(p: Person) {
  return p.name
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("@", "＠")
    .replace(/[\r\n]/g, " ");
}
export function attribute(input: string, author: Person | null, assigned: Person[]) {
  const { body } = strip(input);
  if (!author && !assigned.length) return body;
  const meta: Meta = {};
  const lines = [];
  if (author) {
    meta.author = author.id;
    lines.push(`By: ${label(author)}`);
  }
  if (assigned.length) {
    meta.assignees = assigned.map((p) => p.id);
    lines.push(`Assigned to: ${assigned.map(label).join(", ")}`);
  }
  return (
    "<!-- portal:meta " +
    JSON.stringify(meta) +
    " -->\n<sub>" +
    lines.join(" · ") +
    "</sub>\n\n" +
    body
  );
}
function prose(input: string, transform: (s: string) => string) {
  let cursor = 0,
    output = "";
  type Part = {
    type: string;
    children?: Part[];
    position?: { start: { offset?: number }; end: { offset?: number } };
  };
  function visit(node: Part) {
    if (node.type === "text") {
      const start = node.position?.start.offset,
        end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      output += input.slice(cursor, start) + transform(input.slice(start, end));
      cursor = end;
    } else if (node.type !== "link" && node.type !== "linkReference") node.children?.forEach(visit);
  }
  visit(fromMarkdown(input));
  return output + input.slice(cursor);
}
function safe(name: string) {
  return name.replace(/[^\p{L}\p{N} .-]/gu, " ");
}
export function compose(input: string, people: Person[]) {
  const targets = new Set<string>();
  const body = prose(input, (s) =>
    s.replace(/@\[([\w-]+)\]/g, (raw, id) => {
      const p = people.find((p) => p.id === id);
      if (!p) return raw;
      targets.add(id);
      return p.login ? `@${p.login}` : `＠${safe(p.name)}`;
    }),
  );
  return { body, targets: [...targets] };
}
export function nativeMentions(input: string, people: Person[]) {
  const targets = new Set<string>();
  const body = prose(input, (s) =>
    s.replace(/(?<![\w@/\\])@([\w-]+)\b/g, (raw, login) => {
      const p = people.find((p) => p.login?.toLowerCase() === login.toLowerCase());
      if (!p) return raw;
      targets.add(p.id);
      return `@${safe(p.name)}`;
    }),
  );
  return { body, targets: [...targets] };
}
export function assets(body: string, origin: string) {
  const ids = new Set<string>();
  for (const match of body.matchAll(/https?:\/\/[^\s/<>]+\/assets\/([\w-]+)/gi)) {
    if (match[0] === `${origin}/assets/${match[1]}`) ids.add(match[1]);
  }
  return [...ids];
}
