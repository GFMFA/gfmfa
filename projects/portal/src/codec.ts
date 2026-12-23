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
export function compose(input: string, people: Person[]) {
  const targets = new Set<string>();
  let fence = "";
  const body = input
    .split("\n")
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      return line.replace(/(`+).*?\1|@\[([\w-]+)\]/g, (raw, _, id) => {
        const p = people.find((p) => p.id === id);
        if (!p) return raw;
        targets.add(id);
        return p.login
          ? `@${p.login}`
          : `＠${p.name.replaceAll("@", "＠").replace(/[^\p{L}\p{N} _.-]/gu, "_")}`;
      });
    })
    .join("\n");
  return { body, targets: [...targets] };
}
export function assets(body: string, origin: string) {
  const ids = new Set<string>();
  for (const match of body.matchAll(/https?:\/\/[^\s/<>]+\/assets\/([\w-]+)/gi)) {
    if (match[0] === `${origin}/assets/${match[1]}`) ids.add(match[1]);
  }
  return [...ids];
}
