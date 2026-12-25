import { fromMarkdown } from "mdast-util-from-markdown";

type Person = { id: string; name: string; login?: string | null };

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

const NATIVE_MENTION = /(?<![\w@/\\])@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)(?![\w-])/g;

export function compose(input: string, people: Person[]) {
  const targets = new Set<string>();
  const body = prose(input, (s) =>
    s
      .replace(/@\[([\w-]+)\]/g, (raw, id) => {
        const p = people.find((person) => person.id === id);
        if (!p) return raw;
        targets.add(id);
        return `＠${safe(p.name)}`;
      })
      .replace(NATIVE_MENTION, (raw, login) => {
        const p = people.find((person) => person.login?.toLowerCase() === login.toLowerCase());
        if (!p) return raw;
        targets.add(p.id);
        return `＠${safe(p.name)}`;
      }),
  );
  return { body, targets: [...targets] };
}

export function nativeMentions(input: string, people: Person[]) {
  const targets = new Set<string>();
  const body = prose(input, (s) =>
    s.replace(NATIVE_MENTION, (raw, login) => {
      const p = people.find((person) => person.login?.toLowerCase() === login.toLowerCase());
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
