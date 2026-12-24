export type Reference = {
  title: string;
  tags: string;
  source: string;
  images: { id: string; source: string }[];
  note: string;
};

const marker = "<!-- portal:reference v1 -->";
const collection = "<!-- portal:collection v1 -->\n\n";

export function collectionBody(text: string) {
  return collection + text.trim();
}

export function description(body: string) {
  const text = body.replaceAll("\r\n", "\n");
  return text.startsWith(collection) ? text.slice(collection.length) : null;
}

export function sourceLink(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
  return url.href.replaceAll("(", "%28").replaceAll(")", "%29");
}

export function writeReference(record: Reference, origin: string) {
  const source = (url: string) => `[Source](${url})`;
  return [
    marker,
    record.title && `### ${record.title}`,
    record.tags && `Tags: ${record.tags}`,
    record.source && source(record.source),
    ...record.images.map(
      ({ id, source: url }) => `[Image](${origin}/assets/${id})${url ? ` · ${source(url)}` : ""}`,
    ),
    record.note && `---\n\n${record.note}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function readReference(input: string, origin: string): Reference | null {
  const parts = input.replaceAll("\r\n", "\n").split("\n\n");
  if (parts.shift() !== marker) return null;
  const title = parts[0]?.startsWith("### ") ? (parts.shift()?.slice(4) ?? "") : "";
  const tags = parts[0]?.startsWith("Tags: ") ? (parts.shift()?.slice(6) ?? "") : "";
  const source = parts[0]?.startsWith("[Source](") ? (parts.shift()?.slice(9, -1) ?? "") : "";
  const images: Reference["images"] = [];
  while (parts[0]?.startsWith("[Image](")) {
    const match = /^\[Image\]\(([^()]+)\/assets\/([\w-]+)\)(?: · \[Source\]\(([^()]+)\))?$/.exec(
      parts.shift() ?? "",
    );
    if (!match || match[1] !== origin) return null;
    images.push({ id: match[2], source: match[3] ?? "" });
  }
  const note = parts.shift() === "---" ? parts.join("\n\n") : "";
  if (!images.length && !source) return null;
  if ([title, tags].some((line) => /[\r\n]/.test(line))) return null;
  if (
    [source, ...images.map((image) => image.source)].some((url) => url && sourceLink(url) !== url)
  )
    return null;
  const result = { title, tags, source, images, note };
  // Native edits outside the template must stay visible in the standard thread.
  return writeReference(result, origin) === input.replaceAll("\r\n", "\n") ? result : null;
}
