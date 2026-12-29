import { type Block, elements, type Lead } from "./content.ts";
import { type BatchReader, batchMap, parseRows } from "./database.ts";
import {
  attachment as isAttachment,
  prose as isProse,
  reference as isReference,
} from "./projections.ts";
import type { Link, Position } from "./reading.ts";
import type { DriveItem, EntryMeta, Handle, Member } from "./records.ts";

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

const authorName = `coalesce(nullif(json_extract(m.data,'$.displayName'),''),json_extract(m.data,'$.realName'))`;
export const attribution = `${authorName} AS author, m.active AS authorActive, CASE WHEN m.active THEN json_extract(m.data,'$.avatar') END AS authorAvatar`;

// Don't use a partial sentence without its mentions or citations.
export const staticSummary = `CASE WHEN json_extract(e.data,'$.lead') IS NULL
  THEN json_extract(e.data,'$.summary') ELSE '' END`;

// Compact precomputed meta with fallback to blocks only for pre-migration rows.
export function metaCols(col: string, patterns: string[], blocksAlias = "blocks") {
  const cond = patterns.map((p) => `instr(${col},'"${p}"')>0`).join(" OR ");
  return `json_extract(${col},'$.meta') AS meta, CASE WHEN json_extract(${col},'$.meta') IS NULL AND (${cond}) THEN json_extract(${col},'$.blocks') END AS ${blocksAlias}`;
}

export function bylinesOf(members: Iterable<Member>) {
  return Object.fromEntries(
    [...members].map((m) => [
      m.id,
      { name: m.displayName || m.realName, active: m.active, avatar: m.avatar },
    ]),
  );
}

export function leadRefs(lead: Lead) {
  const mentions: string[] = [];
  const citations: string[] = [];
  for (const part of lead) {
    if (typeof part === "string") continue;
    if (part.kind === "mention") mentions.push(part.member);
    else citations.push(part.entry);
  }
  return { mentions, citations };
}

function extractBlockMeta(blocks: Block[], includeSources: boolean) {
  const attachments: string[] = [];
  const links: string[] = [];
  const urls: string[] = [];
  for (const block of blocks) {
    if (isAttachment(block)) attachments.push(block.data.handle);
    else if (isReference(block)) links.push(block.data.target);
    else if (includeSources && isProse(block)) {
      for (const item of elements([block])) if (item.kind === "web") urls.push(item.url);
    }
  }
  return { attachments, links, urls };
}

export function computeEntryMeta(blocks: Block[]): EntryMeta | undefined {
  const { attachments, links, urls } = extractBlockMeta(blocks, true);
  const meta: EntryMeta = {};
  if (attachments.length) meta.attachments = attachments;
  if (links.length) meta.links = links;
  if (urls.length) meta.urls = urls;
  return meta.attachments || meta.links || meta.urls ? meta : undefined;
}

export function parseEntryMeta(
  rawMeta: string | null,
  rawBlocks: string | null,
  includeUrls: boolean,
) {
  if (rawMeta) {
    const m = JSON.parse(rawMeta) as EntryMeta;
    return {
      attachments: m.attachments ?? [],
      links: m.links ?? [],
      urls: includeUrls ? (m.urls ?? []) : [],
    };
  }
  return rawBlocks
    ? extractBlockMeta(JSON.parse(rawBlocks) as Block[], includeUrls)
    : { attachments: [] as string[], links: [] as string[], urls: [] as string[] };
}

const ENTRY_REF_SQL = `SELECT id, post, json_extract(data,'$.lead') AS lead,
  ${metaCols("data", ["reference"])}
  FROM current WHERE kind='entry' AND id IN (SELECT value FROM json_each(?))`;

type RawRefRow = {
  id: string;
  post: string;
  lead: string | null;
  meta: string | null;
  blocks: string | null;
};

// Unified batched reference labeling for both ReadSession and Change.
// Resolves Drive item names and member mentions at read time without copying.
export async function labelReferences(
  r: BatchReader,
  visibleSpaces: string[],
  rows: ({ entry: string | null; summary: string } | { id: string; summary: string })[],
  verifyFinal = false,
) {
  const needed = rows.flatMap((row) => {
    const entry = "entry" in row ? row.entry : row.id;
    return entry && !row.summary ? [{ entry, row }] : [];
  });
  if (!needed.length) return {} as Record<string, number>;
  const [entriesRes] = await r.batch([
    r.sql(ENTRY_REF_SQL, JSON.stringify([...new Set(needed.map((n) => n.entry))])),
  ]);
  const parsed = (entriesRes.results as RawRefRow[]).map((row) => {
    const lead = row.lead ? (JSON.parse(row.lead) as Lead) : ([] as Lead);
    return {
      id: row.id,
      post: row.post,
      lead,
      refs: leadRefs(lead),
      target: parseEntryMeta(row.meta, row.blocks, false).links[0] ?? null,
    };
  });
  const targetIds = [...new Set(parsed.flatMap((row) => (row.target ? [row.target] : [])))];
  const memberIds = [...new Set(parsed.flatMap((row) => row.refs.mentions))];
  const citationIds = [...new Set(parsed.flatMap((row) => row.refs.citations))];

  const wave = await batchMap(
    r,
    {
      items: targetIds.length
        ? r.sql(
            `SELECT data FROM current WHERE kind='item' AND removed IS NULL
             AND id IN (SELECT value FROM json_each(?)) AND space IN (SELECT value FROM json_each(?))`,
            JSON.stringify(targetIds),
            JSON.stringify(visibleSpaces),
          )
        : undefined,
      members: memberIds.length
        ? r.sql(
            "SELECT data FROM current WHERE kind='member' AND id IN (SELECT value FROM json_each(?))",
            JSON.stringify(memberIds),
          )
        : undefined,
      citations: citationIds.length
        ? r.sql(
            `SELECT id, post, seq_num AS seq FROM current
             WHERE kind='entry' AND id IN (SELECT value FROM json_each(?)) AND trashed=0`,
            JSON.stringify(citationIds),
          )
        : undefined,
    },
    verifyFinal,
  );
  const targets = wave.items
    ? Object.fromEntries(parseRows<DriveItem>(wave.items).map((i) => [i.id, i]))
    : {};
  const names = wave.members ? bylinesOf(parseRows<Member>(wave.members)) : {};
  const cited = (wave.citations?.results ?? []) as { id: string; post: string; seq: number }[];
  const byPost = new Map(
    Array.from(
      Map.groupBy(cited, (e) => e.post),
      ([post, list]) => [post, Object.fromEntries(list.map((e) => [e.id, e]))],
    ),
  );
  const versions: Record<string, number> = {};
  const labels = new Map(
    parsed.map((row) => {
      if (!row.lead.length && row.target) versions[row.target] = targets[row.target]?.version ?? 0;
      const label = row.lead.length
        ? sentence(row.lead, names, byPost.get(row.post) ?? {})
        : row.target
          ? (targets[row.target]?.name ?? "此内容不可用")
          : "";
      return [row.id, label];
    }),
  );
  for (const { entry, row } of needed) row.summary = labels.get(entry) ?? "";
  return versions;
}

export interface ReplyCardRow {
  id: string;
  author: string;
  created: number;
  summary: string;
  lead: string | null;
  meta: string | null;
  blocks: string | null;
}

// Pulls compact precomputed meta (omitting full prose blocks, and omitting
// source URLs for Gallery) so 500-reply views stay inside Workers' memory budget.
export function replyCardsSql(post: string, includeUrls = true) {
  const metaExpr = includeUrls
    ? metaCols("e.data", ["attachment", "reference", "web"])
    : `json_remove(json_extract(e.data,'$.meta'),'$.urls') AS meta, CASE WHEN json_extract(e.data,'$.meta') IS NULL AND (instr(e.data,'"attachment"')>0 OR instr(e.data,'"reference"')>0) THEN json_extract(e.data,'$.blocks') END AS blocks`;
  return {
    sql: `SELECT e.id, e.created_at AS created,
      json_extract(e.data,'$.summary') AS summary, json_extract(e.data,'$.lead') AS lead,
      ${metaExpr},
      ${authorName} AS author
      FROM current e JOIN current m ON m.kind='member' AND m.id=e.author
      WHERE e.kind='entry' AND e.post=? AND e.seq_num>1 AND e.trashed=0`,
    args: [post] as const,
  };
}

export function filterCards(
  rows: Position[],
  entries: Link[],
  cards: ReplyCardRow[],
  handles: Map<string, Handle>,
  links: Record<string, DriveItem>,
  names: Record<string, { name: string }>,
  view: string,
  filter: string,
) {
  const term = filter.trim().toLowerCase();
  const targetsById = Object.fromEntries(
    entries.filter((e) => !e.unavailable).map((e) => [e.id, e]),
  );
  const parsed = new Map(
    cards.map((card) => {
      const meta = parseEntryMeta(card.meta, card.blocks, view === "table");
      const summary =
        term && card.lead
          ? sentence(JSON.parse(card.lead) as Lead, names, targetsById)
          : card.summary;
      return [card.id, { card, summary, meta }];
    }),
  );
  const found = rows.filter((row) => {
    const item = parsed.get(row.id);
    if (!item) return false;
    const refItems = item.meta.links.flatMap((id) => (links[id] ? [links[id]] : []));
    const images = item.meta.attachments
      .map((id) => handles.get(id))
      .filter((asset) => asset?.owner === item.card.id && asset.mime.startsWith("image/"));
    if (view === "gallery")
      return !!images.length || refItems.some((ref) => ref.mime?.startsWith("image/"));
    const values = [
      item.card.author,
      `#${row.seq}`,
      item.summary,
      new Date(item.card.created).toISOString().slice(0, 10),
      ...item.meta.urls.map((url) => new URL(url).host),
      ...refItems.map((ref) => ref.name),
      ...images.map((img) => img?.name ?? ""),
    ];
    return values.some((value) => value.toLowerCase().includes(term));
  });
  return { rows: found, withoutImages: view === "gallery" ? rows.length - found.length : 0 };
}
