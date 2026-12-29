import type { Lead } from "./content.ts";
import type { Change } from "./database.ts";
import { resolveItems } from "./drive.ts";
import type { Link, Position } from "./reading.ts";
import type { Member } from "./records.ts";

export function sentence(
  lead: Lead,
  names: Record<string, { name: string }>,
  targets: Record<string, { seq: number }>,
) {
  return lead
    .map((part) => {
      if (typeof part === "string") return part;
      if (part.kind === "mention")
        return names[part.member] ? `@${names[part.member].name}` : "此内容不可用";
      return targets[part.entry] ? `#${targets[part.entry].seq}` : "此内容不可用";
    })
    .join("")
    .trim()
    .slice(0, 160);
}

interface Excerpt {
  lead: string | null;
  id: string;
  author: string;
  created: number;
  summary: string;
  attachments: string;
  links: string;
  sources: string;
}

// Select narrow fields across the Post before pagination. Reading a Gallery
// shouldn't transfer every paragraph or the edit history into the Worker.
async function excerpts(tx: Change, post: string, table: boolean) {
  const { results } = await tx
    .sql(
      `SELECT e.id,json_extract(e.data,'$.created') AS created,
   json_extract(e.data,'$.summary') AS summary,json_extract(e.data,'$.lead') AS lead,
   coalesce(nullif(json_extract(m.data,'$.displayName'),''),json_extract(m.data,'$.realName')) AS author,
   (SELECT json_group_array(json_extract(b.value,'$.data.handle')) FROM json_each(e.data,'$.blocks') b
     WHERE json_extract(b.value,'$.type')='attachment' AND json_extract(b.value,'$.schemaVersion')=1) AS attachments,
   (SELECT json_group_array(json_extract(b.value,'$.data.target')) FROM json_each(e.data,'$.blocks') b
     WHERE json_extract(b.value,'$.type')='reference' AND json_extract(b.value,'$.schemaVersion')=1) AS links,
   CASE WHEN ? THEN (SELECT json_group_array(j.value) FROM json_each(e.data,'$.blocks') b,json_tree(b.value,'$.data') j
     WHERE json_extract(b.value,'$.type')='prose' AND json_extract(b.value,'$.schemaVersion')=1 AND j.key='url') ELSE '[]' END AS sources
   FROM current e JOIN current m ON m.kind='member' AND m.id=json_extract(e.data,'$.author')
   WHERE e.kind='entry' AND json_extract(e.data,'$.post')=? AND json_extract(e.data,'$.seq')>1
    AND NOT coalesce(json_extract(e.data,'$.trashed'),0)`,
      Number(table),
      post,
    )
    .all<Excerpt>();
  return results;
}
const ids = (raw: string): string[] => JSON.parse(raw);
export async function narrow(
  tx: Change,
  me: Member,
  post: string,
  rows: Position[],
  entries: Link[],
  view?: string,
  filter = "",
) {
  const term = filter.trim().toLowerCase();
  if (view !== "gallery" && !(view === "table" && term)) return { rows, withoutImages: 0 };
  const cards = await excerpts(tx, post, view === "table");
  if (term) {
    const marked = cards.flatMap((card) =>
      card.lead ? [{ card, lead: JSON.parse(card.lead) as Lead }] : [],
    );
    const ids = marked.flatMap(({ lead }) =>
      lead.flatMap((p) => (typeof p !== "string" && p.kind === "mention" ? [p.member] : [])),
    );
    const authors = ids.length
      ? await tx.list("member", "id IN (SELECT value FROM json_each(?))", JSON.stringify(ids))
      : [];
    const names = Object.fromEntries(
      authors.map((m) => [m.id, { name: m.displayName || m.realName }]),
    );
    const targets = Object.fromEntries(entries.filter((e) => !e.unavailable).map((e) => [e.id, e]));
    for (const { card, lead } of marked) card.summary = sentence(lead, names, targets);
  }
  const links = await resolveItems(
    tx,
    me,
    cards.flatMap((row) => ids(row.links)),
  );
  const media = await tx.list(
    "handle",
    "id IN (SELECT value FROM json_each(?))",
    JSON.stringify(cards.flatMap((row) => ids(row.attachments))),
  );
  const handles = new Map(media.map((asset) => [asset.id, asset]));
  const visible = new Map(cards.map((card) => [card.id, card]));
  const found = rows.filter((row) => {
    const card = visible.get(row.id);
    if (!card) return false;
    const targets = ids(card.links).flatMap((id) => (links[id] ? [links[id]] : []));
    const images = ids(card.attachments)
      .map((id) => handles.get(id))
      .filter((asset) => asset?.owner === card.id && asset.mime.startsWith("image/"));
    if (view === "gallery")
      return !!images.length || targets.some((item) => item.mime?.startsWith("image/"));
    const values = [
      card.author,
      `#${row.seq}`,
      card.summary,
      new Date(card.created).toISOString().slice(0, 10),
      ...ids(card.sources).map((url) => new URL(url).host),
      ...targets.map((item) => item.name),
      ...images.map((item) => item?.name ?? ""),
    ];
    return values.some((value) => value.toLowerCase().includes(term));
  });
  return { rows: found, withoutImages: view === "gallery" ? rows.length - found.length : 0 };
}
