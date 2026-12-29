import { type Block, elements, type Lead } from "./content.ts";
import { type Change, parseRows, type ReadSession } from "./database.ts";
import { resolveItems } from "./drive.ts";
import {
  attachment as isAttachment,
  prose as isProse,
  reference as isReference,
} from "./projections.ts";
import type { Link, Position } from "./reading.ts";
import type { DriveItem, Entry, EntryMeta, Handle, Member } from "./records.ts";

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

function collectWebUrls(block: Extract<Block, { type: "prose" }>, urls: string[]) {
  for (const row of block.data) {
    const items = "content" in row ? row.content : row.kind === "table" ? row.rows.flat(2) : [];
    for (const item of items) if (item.kind === "web") urls.push(item.url);
  }
}

export function extractBlockMeta(blocks: Block[], includeSources: boolean) {
  const attachments: string[] = [];
  const links: string[] = [];
  const urls: string[] = [];
  for (const block of blocks) {
    if (isAttachment(block)) attachments.push(block.data.handle);
    else if (isReference(block)) links.push(block.data.target);
    else if (includeSources && isProse(block)) collectWebUrls(block, urls);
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
  if (!rawBlocks)
    return { attachments: [] as string[], links: [] as string[], urls: [] as string[] };
  return extractBlockMeta(JSON.parse(rawBlocks) as Block[], includeUrls);
}

const ENTRY_REF_SQL = `SELECT id, post, json_extract(data,'$.lead') AS lead,
  json_extract(data,'$.meta') AS meta,
  CASE WHEN json_extract(data,'$.meta') IS NULL AND instr(data,'"reference"')>0
    THEN json_extract(data,'$.blocks') END AS blocks
  FROM current WHERE kind='entry' AND id IN (SELECT value FROM json_each(?))`;

type RawRefRow = {
  id: string;
  post: string;
  lead: string | null;
  meta: string | null;
  blocks: string | null;
};

function parseRefRows(rows: RawRefRow[]) {
  const parsed = rows.map((row) => {
    const lead = row.lead ? (JSON.parse(row.lead) as Lead) : ([] as Lead);
    const target = parseEntryMeta(row.meta, row.blocks, false).links[0] ?? null;
    return { id: row.id, post: row.post, lead, target };
  });
  const targetIds = [...new Set(parsed.flatMap((r) => (r.target ? [r.target] : [])))];
  const memberIds = [
    ...new Set(
      parsed.flatMap((r) =>
        r.lead.flatMap((p) => (typeof p !== "string" && p.kind === "mention" ? [p.member] : [])),
      ),
    ),
  ];
  const citationIds = [
    ...new Set(
      parsed.flatMap((r) =>
        r.lead.flatMap((p) => (typeof p !== "string" && p.kind === "citation" ? [p.entry] : [])),
      ),
    ),
  ];
  return { parsed, targetIds, memberIds, citationIds };
}

function applyLabels(
  needed: { entry: string; row: { summary: string } }[],
  parsed: ReturnType<typeof parseRefRows>["parsed"],
  targets: Record<string, DriveItem>,
  names: Record<string, { name: string }>,
  cited: { id: string; post: string; seq: number }[],
) {
  const versions: Record<string, number> = {};
  const byPost = new Map(
    Array.from(
      Map.groupBy(cited, (e) => e.post),
      ([post, list]) => [post, Object.fromEntries(list.map((e) => [e.id, e]))],
    ),
  );
  const labels = new Map(
    parsed.map((row) => {
      const numbers = byPost.get(row.post) ?? {};
      if (!row.lead.length && row.target) versions[row.target] = targets[row.target]?.version ?? 0;
      const label = row.lead.length
        ? sentence(row.lead, names, numbers)
        : row.target
          ? (targets[row.target]?.name ?? "此内容不可用")
          : "";
      return [row.id, label];
    }),
  );
  for (const { entry, row } of needed) row.summary = labels.get(entry) ?? "";
  return versions;
}

function missingSummaryRows(
  rows: ({ entry: string | null; summary: string } | { id: string; summary: string })[],
) {
  return rows.flatMap((row) => {
    const entry = "entry" in row ? row.entry : row.id;
    return entry && !row.summary ? [{ entry, row }] : [];
  });
}

// Batched version for ReadSession (1-2 D1 RTTs total, zero blocks scan when meta exists).
export async function labelReferencesBatch(
  r: ReadSession,
  _me: Member,
  visibleSpaces: string[],
  rows: ({ entry: string | null; summary: string } | { id: string; summary: string })[],
  verifyFinal = false,
) {
  const needed = missingSummaryRows(rows);
  if (!needed.length) return {} as Record<string, number>;
  const entryIds = [...new Set(needed.map((n) => n.entry))];
  const [entriesRes] = await r.batch([r.sql(ENTRY_REF_SQL, JSON.stringify(entryIds))]);
  const { parsed, targetIds, memberIds, citationIds } = parseRefRows(
    entriesRes.results as RawRefRow[],
  );
  const stmts: D1PreparedStatement[] = [];
  const itemIdx = targetIds.length ? stmts.length : -1;
  if (targetIds.length) {
    stmts.push(
      r.sql(
        `SELECT data FROM current WHERE kind='item' AND removed IS NULL
         AND id IN (SELECT value FROM json_each(?)) AND space IN (SELECT value FROM json_each(?))`,
        JSON.stringify(targetIds),
        JSON.stringify(visibleSpaces),
      ),
    );
  }
  const memIdx = memberIds.length ? stmts.length : -1;
  if (memberIds.length) {
    stmts.push(
      r.sql(
        "SELECT data FROM current WHERE kind='member' AND id IN (SELECT value FROM json_each(?))",
        JSON.stringify(memberIds),
      ),
    );
  }
  const citIdx = citationIds.length ? stmts.length : -1;
  if (citationIds.length) {
    stmts.push(
      r.sql(
        `SELECT id, post, seq_num AS seq FROM current
         WHERE kind='entry' AND id IN (SELECT value FROM json_each(?)) AND trashed=0`,
        JSON.stringify(citationIds),
      ),
    );
  }
  const wave = stmts.length ? await r.batch(stmts, { verify: verifyFinal }) : [];
  const targets =
    itemIdx >= 0
      ? Object.fromEntries(
          parseRows<DriveItem>(wave[itemIdx] as D1Result<{ data: string }>).map((i) => [i.id, i]),
        )
      : {};
  const names =
    memIdx >= 0
      ? Object.fromEntries(
          parseRows<Member>(wave[memIdx] as D1Result<{ data: string }>).map((m) => [
            m.id,
            { name: m.displayName || m.realName },
          ]),
        )
      : {};
  const cited =
    citIdx >= 0 ? (wave[citIdx].results as { id: string; post: string; seq: number }[]) : [];
  return applyLabels(needed, parsed, targets, names, cited);
}

// Operate only on authorized, live excerpts. Resolve references at read time,
// never copy another Space's names into a Post or a notification.
export async function labelReferences(
  tx: Change,
  me: Member,
  rows: ({ entry: string | null; summary: string } | { id: string; summary: string })[],
) {
  const needed = missingSummaryRows(rows);
  if (!needed.length) return {} as Record<string, number>;
  const { results } = await tx
    .sql(ENTRY_REF_SQL, JSON.stringify([...new Set(needed.map((n) => n.entry))]))
    .all<RawRefRow>();
  const { parsed, targetIds, memberIds, citationIds } = parseRefRows(results);
  const targets = await resolveItems(tx, me, targetIds);
  const members = memberIds.length ? await tx.getMany("member", memberIds) : [];
  const names = Object.fromEntries(
    members.map((m) => [m.id, { name: m.displayName || m.realName }]),
  );
  const cited = citationIds.length
    ? (
        await tx
          .sql(
            `SELECT id, post, seq_num AS seq FROM current
             WHERE kind='entry' AND id IN (SELECT value FROM json_each(?)) AND trashed=0`,
            JSON.stringify(citationIds),
          )
          .all<{ id: string; post: string; seq: number }>()
      ).results
    : [];
  return applyLabels(needed, parsed, targets, names, cited);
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

// Pulls compact precomputed meta (omitting full prose blocks) so 500-reply
// Gallery/Table views stay well inside Workers' 128 MB isolate memory budget.
export function replyCardsSql(post: string) {
  return {
    sql: `SELECT e.id, e.created_at AS created,
      json_extract(e.data,'$.summary') AS summary, json_extract(e.data,'$.lead') AS lead,
      json_extract(e.data,'$.meta') AS meta,
      CASE WHEN json_extract(e.data,'$.meta') IS NULL AND (
        instr(e.data,'"attachment"')>0 OR instr(e.data,'"reference"')>0 OR instr(e.data,'"web"')>0
      ) THEN json_extract(e.data,'$.blocks') END AS blocks,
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
  const isTable = view === "table";
  const targetsById = Object.fromEntries(
    entries.filter((e) => !e.unavailable).map((e) => [e.id, e]),
  );
  const parsed = new Map(
    cards.map((card) => {
      const meta = parseEntryMeta(card.meta, card.blocks, isTable);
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

export async function identify(
  tx: Change,
  me: Member,
  post: string,
  entries: Entry[],
  additional: string[] = [],
) {
  const ids = entries.flatMap((row) => [
    ...(row.replyTo ? [row.replyTo] : []),
    ...elements(row.blocks).flatMap((i) => (i.kind === "citation" ? [i.entry] : [])),
  ]);
  const targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">> = {};
  let linkVersions: Record<string, number> = {};
  if (ids.length) {
    const { results } = await tx
      .sql(
        `SELECT id, author, seq_num AS seq, ${staticSummary} AS summary
         FROM current e WHERE kind='entry' AND post=? AND trashed=0
         AND id IN (SELECT value FROM json_each(?))`,
        post,
        JSON.stringify([...new Set(ids)]),
      )
      .all<Pick<Entry, "author" | "id" | "seq" | "summary">>();
    linkVersions = await labelReferences(tx, me, results);
    for (const row of results) targets[row.id] = row;
  }
  const people = entries.flatMap((row) => [
    row.author,
    ...elements(row.blocks).flatMap((i) => (i.kind === "mention" ? [i.member] : [])),
  ]);
  people.push(...additional, ...Object.values(targets).map((row) => row.author));
  const authors = await tx.getMany("member", people);
  const bylines = Object.fromEntries(
    authors.map((m) => [
      m.id,
      { name: m.displayName || m.realName, active: m.active, avatar: m.avatar },
    ]),
  );
  return { targets, bylines, linkVersions };
}
