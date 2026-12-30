import { type Block, elements, type Lead } from "./content.ts";
import {
  type BatchReader,
  batchMap,
  type DriveItemRow,
  type MemberRow,
  toDriveItem,
  toMember,
} from "./database.ts";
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

const authorName = "coalesce(nullif(m.display_name, ''), m.real_name)";
export const attribution = `${authorName} AS author, m.active AS authorActive, CASE WHEN m.active = 1 THEN m.avatar_handle_id END AS authorAvatar`;
export const staticSummary = "CASE WHEN e.lead IS NULL THEN e.summary ELSE '' END";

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
    (part.kind === "mention" ? mentions : citations).push(
      part.kind === "mention" ? part.member : part.entry,
    );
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
  const meta: EntryMeta = {
    ...(attachments.length && { attachments }),
    ...(links.length && { links }),
    ...(urls.length && { urls }),
  };
  return meta.attachments || meta.links || meta.urls ? meta : undefined;
}

export function parseEntryMeta(rawMeta: string | null, includeUrls: boolean) {
  if (!rawMeta) return { attachments: [] as string[], links: [] as string[], urls: [] as string[] };
  const m = JSON.parse(rawMeta) as EntryMeta;
  return {
    attachments: m.attachments ?? [],
    links: m.links ?? [],
    urls: includeUrls ? (m.urls ?? []) : [],
  };
}

const ENTRY_REF_SQL = `SELECT id, post_id AS post, lead, meta
  FROM entries WHERE id IN (SELECT value FROM json_each(?))`;

type RawRefRow = {
  id: string;
  post: string;
  lead: string | null;
  meta: string | null;
};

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
      target: parseEntryMeta(row.meta, false).links[0] ?? null,
    };
  });
  const targetIds = [...new Set(parsed.flatMap((row) => (row.target ? [row.target] : [])))];
  const memberIds = [...new Set(parsed.flatMap((row) => row.refs.mentions))];
  const citationIds = [...new Set(parsed.flatMap((row) => row.refs.citations))];

  const wave = await batchMap(
    r,
    {
      items: targetIds.length ? r.itemsIn(targetIds, visibleSpaces) : undefined,
      members: memberIds.length
        ? r.sql(
            `SELECT id, email, real_name, display_name, bio, contacts, avatar_handle_id,
             org_admin, active, activation_at, profile_version, auth_version, name_keys
             FROM members WHERE id IN (SELECT value FROM json_each(?))`,
            JSON.stringify(memberIds),
          )
        : undefined,
      citations: citationIds.length
        ? r.sql(
            "SELECT id, post_id AS post, seq FROM entries WHERE id IN (SELECT value FROM json_each(?)) AND trashed = 0",
            JSON.stringify(citationIds),
          )
        : undefined,
    },
    verifyFinal,
  );
  const targets = wave.items
    ? Object.fromEntries(
        (wave.items.results as DriveItemRow[]).map((row) => {
          const item = toDriveItem(row);
          return [item.id, item];
        }),
      )
    : {};
  const names = wave.members ? bylinesOf((wave.members.results as MemberRow[]).map(toMember)) : {};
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

export interface ReplySummaryRow {
  id: string;
  author: string;
  created: number;
  summary: string;
  lead: string | null;
  meta: string | null;
}

export function replySummarySql(post: string) {
  return {
    sql: `SELECT e.id, e.created_at AS created, e.summary, e.lead, e.meta,
      ${authorName} AS author
      FROM entries e
      JOIN members m ON m.id = e.author_id
      WHERE e.post_id = ? AND e.seq > 1 AND e.trashed = 0`,
    args: [post] as const,
  };
}

export function filterReplies(
  rows: Position[],
  entries: Link[],
  cards: ReplySummaryRow[],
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
      const meta = parseEntryMeta(card.meta, view === "table");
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
