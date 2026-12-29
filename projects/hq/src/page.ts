import { elements, type Lead } from "./content.ts";
import { parseRows, type ReadSession, requireThat } from "./database.ts";
import type { Asset } from "./handles.ts";
import { attachment as isAttachment, reference as isReference } from "./projections.ts";
import { discussion, type Link, type Order, type Position } from "./reading.ts";
import type { DriveItem, Entry, Handle, Member, Post, Reaction } from "./records.ts";
import { digest, same } from "./secrets.ts";
import {
  filterCards,
  parseEntryMeta,
  type ReplyCardRow,
  replyCardsSql,
  sentence,
  staticSummary,
} from "./view-index.ts";

export interface Query {
  id: string;
  order?: Order;
  view?: "discussion" | "gallery" | "table";
  filter?: string;
  target?: string;
  cursor?: string;
}

export interface PagePreload {
  index: Link[];
  initialEntries?: Entry[];
  reactions?: Reaction[];
  handles?: Handle[];
  cards?: ReplyCardRow[];
}

const pageSize = 30;

async function windowOf(rows: Position[], query: Query, key: string, member: string) {
  const order = query.order ?? "oldest";
  const sign = (value: string) =>
    digest(
      key,
      "page",
      member,
      query.id,
      query.view ?? "discussion",
      order,
      query.filter ?? "",
      value,
    );
  const encode = async (row: Position, side: string) => {
    const value = [side, row.group, row.seq].join(".");
    return btoa(`${value}.${await sign(value)}`);
  };
  let start = 0,
    end = pageSize;
  if (query.target) {
    const at = rows.findIndex((row) => row.id === query.target);
    requireThat(at !== -1);
    start = Math.max(0, Math.min(at - 15, rows.length - pageSize));
    end = start + pageSize;
  } else if (query.cursor) {
    let value = "";
    try {
      value = atob(query.cursor);
    } catch {
      requireThat(false);
    }
    const [side, group, seq, tag] = value.split(".");
    requireThat(same(tag ?? "", await sign([side, group, seq].join("."))));
    const direction = order === "newest" ? -1 : 1;
    const delta = (row: Position) =>
      direction * (row.group - Number(group) || row.seq - Number(seq));
    if (side === "before") {
      end = rows.findLastIndex((row) => delta(row) < 0) + 1;
      start = Math.max(0, end - pageSize);
    } else {
      start = rows.findIndex((row) => delta(row) > 0);
      if (start < 0) start = rows.length;
      end = start + pageSize;
    }
  }
  const items = rows.slice(start, end);
  const previous = start > 0 && items.length ? await encode(items[0], "before") : undefined;
  const next =
    end < rows.length && items.length ? await encode(items[items.length - 1], "after") : undefined;
  return { items, previous, next };
}

function placeholder(post: Post, seq: number, id = ""): Entry {
  return {
    id,
    unavailable: true,
    post: post.id,
    space: post.space,
    seq,
    author: "",
    title: "",
    blocks: [],
    summary: "",
    created: 0,
    published: 0,
    version: 0,
  };
}

function firstRefTarget(entry: Entry): string | null {
  return entry.meta?.links?.[0] ?? entry.blocks.find(isReference)?.data.target ?? null;
}

class PageCache {
  items = new Map<string, DriveItem>();
  members = new Map<string, Member>();
  handles = new Map<string, Handle>();
  entries = new Map<string, Entry>();
  r: ReadSession;
  visibleSpaces: string[];

  constructor(r: ReadSession, visibleSpaces: string[], preloaded?: PagePreload) {
    this.r = r;
    this.visibleSpaces = visibleSpaces;
    for (const h of preloaded?.handles ?? []) this.handles.set(h.id, h);
    for (const e of preloaded?.initialEntries ?? []) this.entries.set(e.id, e);
  }

  private queue<T extends { id: string }>(
    stmts: D1PreparedStatement[],
    fillers: ((res: D1Result) => void)[],
    ids: Iterable<string> | undefined,
    map: Map<string, T>,
    stmt: (missing: string[]) => D1PreparedStatement,
  ) {
    const missing = [...new Set(ids ?? [])].filter((id) => !map.has(id));
    if (!missing.length) return;
    stmts.push(stmt(missing));
    fillers.push((res) => {
      for (const row of parseRows<T>(res as D1Result<{ data: string }>)) map.set(row.id, row);
    });
  }

  async fetch(
    req: {
      items?: Iterable<string>;
      members?: Iterable<string>;
      handles?: Iterable<string>;
      entries?: Iterable<string>;
      extra?: D1PreparedStatement[];
    },
    verify = false,
  ) {
    const stmts: D1PreparedStatement[] = [];
    const fillers: ((res: D1Result) => void)[] = [];
    this.queue(stmts, fillers, req.items, this.items, (ids) =>
      this.r.sql(
        `SELECT data FROM current WHERE kind='item' AND removed IS NULL
         AND id IN (SELECT value FROM json_each(?)) AND space IN (SELECT value FROM json_each(?))`,
        JSON.stringify(ids),
        JSON.stringify(this.visibleSpaces),
      ),
    );
    this.queue(stmts, fillers, req.members, this.members, (ids) =>
      this.r.sql(
        "SELECT data FROM current WHERE kind='member' AND id IN (SELECT value FROM json_each(?))",
        JSON.stringify(ids),
      ),
    );
    this.queue(stmts, fillers, req.handles, this.handles, (ids) =>
      this.r.sql(
        "SELECT data FROM current WHERE kind='handle' AND id IN (SELECT value FROM json_each(?))",
        JSON.stringify(ids),
      ),
    );
    this.queue(stmts, fillers, req.entries, this.entries, (ids) =>
      this.r.sql(
        "SELECT data FROM current WHERE kind='entry' AND trashed=0 AND id IN (SELECT value FROM json_each(?))",
        JSON.stringify(ids),
      ),
    );
    const extraStart = stmts.length;
    stmts.push(...(req.extra ?? []));
    if (!stmts.length) return [] as D1Result[];
    const wave = await this.r.batch(stmts, { verify });
    for (let i = 0; i < fillers.length; i++) fillers[i](wave[i]);
    return wave.slice(extraStart);
  }
}

type RawTarget = {
  id: string;
  author: string;
  seq: number;
  summary: string;
  lead: Lead;
  refTarget: string | null;
};

const TARGET_SQL = `SELECT id, author, seq_num AS seq, ${staticSummary} AS summary,
  json_extract(data,'$.lead') AS lead,
  json_extract(data,'$.meta') AS meta,
  CASE WHEN json_extract(data,'$.meta') IS NULL AND instr(data,'"reference"')>0
    THEN json_extract(data,'$.blocks') END AS blocks
  FROM current e WHERE kind='entry' AND post=? AND trashed=0
  AND id IN (SELECT value FROM json_each(?))`;

const COLLAB_SQL = `SELECT 1 FROM current e LEFT JOIN current t ON t.kind='trash' AND t.id=e.id
  WHERE e.kind='entry' AND e.post=? AND e.author!=?
  AND (t.id IS NULL OR t.expires>?) LIMIT 1`;

function narrowDeps(cards: ReplyCardRow[], term: string) {
  const items = new Set<string>();
  const members = new Set<string>();
  const handles = new Set<string>();
  for (const card of cards) {
    const meta = parseEntryMeta(card.meta, card.blocks, false);
    for (const id of meta.links) items.add(id);
    for (const id of meta.attachments) handles.add(id);
    if (!term || !card.lead) continue;
    for (const p of JSON.parse(card.lead) as Lead) {
      if (typeof p !== "string" && p.kind === "mention") members.add(p.member);
    }
  }
  return { items, members, handles };
}

function buildRawTargets(targetIds: string[], cache: PageCache, fetched?: D1Result): RawTarget[] {
  const out: RawTarget[] = [];
  for (const id of targetIds) {
    const t = cache.entries.get(id);
    if (!t || t.trashed) continue;
    out.push({
      id: t.id,
      author: t.author,
      seq: t.seq,
      summary: t.lead ? "" : t.summary,
      lead: t.lead ?? [],
      refTarget: !t.lead && !t.summary ? firstRefTarget(t) : null,
    });
  }
  for (const row of (fetched?.results ?? []) as {
    id: string;
    author: string;
    seq: number;
    summary: string;
    lead: string | null;
    meta: string | null;
    blocks: string | null;
  }[]) {
    const lead: Lead = !row.summary && row.lead ? JSON.parse(row.lead) : [];
    const refTarget =
      !row.summary && !lead.length
        ? (parseEntryMeta(row.meta, row.blocks, false).links[0] ?? null)
        : null;
    out.push({
      id: row.id,
      author: row.author,
      seq: row.seq,
      summary: row.summary,
      lead,
      refTarget,
    });
  }
  return out;
}

async function loadBase(
  r: ReadSession,
  post: Post,
  narrowView: "gallery" | "table" | undefined,
  cache: PageCache,
  preloaded?: PagePreload,
) {
  if (preloaded) {
    return {
      results: preloaded.index,
      postReactions: preloaded.reactions ?? [],
      cards: preloaded.cards,
    };
  }
  const stmts: D1PreparedStatement[] = [
    r.sql(
      `SELECT id, seq_num AS seq, reply_to AS replyTo,
       (kind='anchor' OR trashed=1) AS unavailable FROM current
       WHERE kind IN ('entry','anchor') AND post=? AND seq_num<=? ORDER BY seq_num`,
      post.id,
      post.last,
    ),
    r.sql("SELECT data FROM current WHERE kind='reaction' AND post=?", post.id),
    r.sql(
      "SELECT data FROM current WHERE kind='handle' AND post=? AND sub_kind='attachment'",
      post.id,
    ),
    r.sql(
      "SELECT data FROM current WHERE kind='entry' AND post=? AND seq_num=1 AND trashed=0",
      post.id,
    ),
  ];
  if (narrowView) {
    const q = replyCardsSql(post.id);
    stmts.push(r.sql(q.sql, ...q.args));
  }
  const wave = await r.batch(stmts);
  for (const h of parseRows<Handle>(wave[2] as D1Result<{ data: string }>))
    cache.handles.set(h.id, h);
  for (const e of parseRows<Entry>(wave[3] as D1Result<{ data: string }>))
    cache.entries.set(e.id, e);
  return {
    results: wave[0].results as Link[],
    postReactions: parseRows<Reaction>(wave[1] as D1Result<{ data: string }>),
    cards: narrowView ? (wave[4].results as ReplyCardRow[]) : undefined,
  };
}

async function applyNarrow(
  r: ReadSession,
  post: Post,
  cache: PageCache,
  ordered: Position[],
  results: Link[],
  narrowView: "gallery" | "table",
  filter: string,
  initialCards?: ReplyCardRow[],
) {
  let cards = initialCards;
  if (!cards) {
    const q = replyCardsSql(post.id);
    const [cRes] = await r.batch([r.sql(q.sql, ...q.args)]);
    cards = cRes.results as ReplyCardRow[];
  }
  await cache.fetch(narrowDeps(cards, filter.trim()));
  const narrowNames = Object.fromEntries(
    [...cache.members.values()].map((m) => [m.id, { name: m.displayName || m.realName }]),
  );
  return filterCards(
    ordered,
    results,
    cards,
    cache.handles,
    Object.fromEntries(cache.items),
    narrowNames,
    narrowView,
    filter,
  );
}

function collectSecondaryDeps(
  me: Member,
  entries: Entry[],
  reactions: Reaction[],
  cache: PageCache,
) {
  const targetIds = [
    ...new Set(
      entries.flatMap((row) => [
        ...(row.replyTo ? [row.replyTo] : []),
        ...elements(row.blocks).flatMap((i) => (i.kind === "citation" ? [i.entry] : [])),
      ]),
    ),
  ];
  const refIds = [
    ...new Set(entries.flatMap((row) => row.blocks.filter(isReference).map((b) => b.data.target))),
  ];
  const memberIds = new Set<string>([
    me.id,
    ...reactions.map((row) => row.member),
    ...entries.flatMap((row) => [
      row.author,
      ...elements(row.blocks).flatMap((i) => (i.kind === "mention" ? [i.member] : [])),
    ]),
  ]);
  const itemIds = new Set<string>(refIds);
  for (const id of targetIds) {
    const t = cache.entries.get(id);
    if (!t || t.trashed) continue;
    memberIds.add(t.author);
    for (const p of t.lead ?? []) {
      if (typeof p !== "string" && p.kind === "mention") memberIds.add(p.member);
    }
    if (!t.summary && !t.lead) {
      const ref = firstRefTarget(t);
      if (ref) itemIds.add(ref);
    }
  }
  const handleIds = entries.flatMap((e) => e.blocks.filter(isAttachment).map((b) => b.data.handle));
  const uncachedTargets = targetIds.filter((id) => !cache.entries.has(id));
  return { targetIds, refIds, memberIds, itemIds, handleIds, uncachedTargets };
}

function collectTargetExtras(rawTargets: RawTarget[], indexSeqs: Record<string, { seq: number }>) {
  const extraMembers = new Set<string>();
  const extraItems = new Set<string>();
  const extraCitations = new Set<string>();
  for (const t of rawTargets) {
    extraMembers.add(t.author);
    for (const p of t.lead) {
      if (typeof p === "string") continue;
      if (p.kind === "mention") extraMembers.add(p.member);
      else if (!indexSeqs[p.entry]) extraCitations.add(p.entry);
    }
    if (t.refTarget) extraItems.add(t.refTarget);
  }
  return { extraMembers, extraItems, extraCitations };
}

async function resolveTargets(
  r: ReadSession,
  post: Post,
  cache: PageCache,
  results: Link[],
  rawTargets: RawTarget[],
  linkVersions: Record<string, number>,
) {
  const indexSeqs: Record<string, { seq: number }> = Object.fromEntries(
    results.filter((x) => !x.unavailable).map((x) => [x.id, { seq: x.seq }]),
  );
  const { extraMembers, extraItems, extraCitations } = collectTargetExtras(rawTargets, indexSeqs);
  const citExtra = extraCitations.size
    ? [
        r.sql(
          "SELECT id, seq_num AS seq FROM current WHERE kind='entry' AND post=? AND trashed=0 AND id IN (SELECT value FROM json_each(?))",
          post.id,
          JSON.stringify([...extraCitations]),
        ),
      ]
    : [];
  const [citRes] = await cache.fetch(
    { items: extraItems, members: extraMembers, extra: citExtra },
    true,
  );
  for (const c of (citRes?.results ?? []) as { id: string; seq: number }[]) indexSeqs[c.id] = c;

  const bylines = Object.fromEntries(
    [...cache.members.values()].map((m) => [
      m.id,
      { name: m.displayName || m.realName, active: m.active, avatar: m.avatar },
    ]),
  );
  const targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">> = {};
  for (const row of rawTargets) {
    let summary = row.summary;
    if (!summary && row.lead.length) {
      summary = sentence(row.lead, bylines, indexSeqs);
    } else if (!summary && row.refTarget) {
      const item = cache.items.get(row.refTarget);
      linkVersions[row.refTarget] = item?.version ?? 0;
      summary = item?.name ?? "此内容不可用";
    }
    targets[row.id] = { id: row.id, author: row.author, seq: row.seq, summary };
  }
  return { bylines, targets };
}

function buildAssetsAndLinks(
  opening: Entry,
  replies: Entry[],
  entries: Entry[],
  refIds: string[],
  cache: PageCache,
  bylines: Record<string, { name: string; active: boolean; avatar?: string }>,
  targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">>,
  linkVersions: Record<string, number>,
) {
  for (const row of [opening, ...replies]) {
    if (row.lead) row.summary = sentence(row.lead, bylines, targets);
  }
  const links: Record<string, DriveItem> = {};
  for (const id of refIds) {
    const item = cache.items.get(id);
    if (item) links[id] = item;
    linkVersions[id] = item?.version ?? 0;
  }
  if (!opening.summary) {
    const link = opening.blocks.find(isReference);
    if (link) opening.summary = links[link.data.target]?.name ?? "此内容不可用";
  }
  const owners = new Set(entries.map((e) => e.id));
  const entryAssets: Record<string, Asset> = {};
  for (const e of entries) {
    for (const block of e.blocks.filter(isAttachment)) {
      const h = cache.handles.get(block.data.handle);
      if (h && h.kind === "attachment" && owners.has(h.owner)) {
        entryAssets[h.id] = { id: h.id, name: h.name, bytes: h.bytes, mime: h.mime };
      }
    }
  }
  return { links, assets: entryAssets };
}

async function loadWindowEntries(
  r: ReadSession,
  post: Post,
  me: Member,
  results: Link[],
  neededIds: string[],
  firstId: string | undefined,
  cache: PageCache,
) {
  const unavailableSet = new Set(results.filter((x) => x.unavailable).map((x) => x.id));
  const missingEntries = neededIds.filter(
    (id) => !unavailableSet.has(id) && !cache.entries.has(id),
  );
  if (!missingEntries.length) return { shared: false, collabChecked: false };
  // Coalesce replyTo targets (known from index) and collab check into window-entry fetch.
  const indexById = new Map(results.map((x) => [x.id, x]));
  const knownReplyTargets = neededIds
    .map((id) => indexById.get(id)?.replyTo)
    .filter((id): id is string => !!id && !unavailableSet.has(id) && !cache.entries.has(id));
  const openingPre = firstId ? cache.entries.get(firstId) : undefined;
  const checkCollab = !!openingPre && openingPre.author === me.id && !openingPre.unavailable;
  const extra = checkCollab ? [r.sql(COLLAB_SQL, post.id, openingPre.author, r.now)] : [];
  const extraRes = await cache.fetch({ entries: [...missingEntries, ...knownReplyTargets], extra });
  return { shared: checkCollab && extraRes[0].results.length > 0, collabChecked: checkCollab };
}

// Deep batched readPage over ReadSession: 2 D1 RTTs for default discussion,
// 3 D1 RTTs for grouped/newest/cursor/gallery (down from 17-22 serial RTTs).
export async function readPage(
  r: ReadSession,
  key: string,
  me: Member,
  post: Post,
  visibleSpaces: string[],
  query: Query,
  preloaded?: PagePreload,
  refreshing = false,
) {
  requireThat(query.order !== "grouped" || !query.view || query.view === "discussion");
  const narrowView =
    query.view === "gallery" || (query.view === "table" && !!(query.filter ?? "").trim())
      ? query.view
      : undefined;

  const cache = new PageCache(r, visibleSpaces, preloaded);
  const { results, postReactions, cards } = await loadBase(r, post, narrowView, cache, preloaded);
  const first = results[0];
  const ordered = discussion(results, query.order ?? "oldest");
  const narrowed = narrowView
    ? await applyNarrow(r, post, cache, ordered, results, narrowView, query.filter ?? "", cards)
    : { rows: ordered, withoutImages: 0 };

  let target = query.target === first?.id ? undefined : query.target;
  if (refreshing && target) {
    const lost = results.find((row) => row.id === target && row.unavailable);
    if (lost)
      target = (narrowed.rows.find((row) => row.seq >= lost.seq) ?? narrowed.rows.at(-1))?.id;
  }
  const { items, previous, next } = await windowOf(narrowed.rows, { ...query, target }, key, me.id);
  const neededIds = [
    ...new Set([first?.id, ...items.map((row) => row.id)].filter((x): x is string => !!x)),
  ];
  let { shared, collabChecked } = await loadWindowEntries(
    r,
    post,
    me,
    results,
    neededIds,
    first?.id,
    cache,
  );

  const entries = neededIds.flatMap((id) => {
    const e = cache.entries.get(id);
    return e && !e.trashed ? [e] : [];
  });
  const map = new Map(entries.map((row) => [row.id, row]));
  const opening = map.get(first?.id) ?? placeholder(post, 1);
  const replies = items.map((row) => ({
    ...(map.get(row.id) ?? placeholder(post, row.seq, row.id)),
    group: row.group,
  }));
  const reactions = postReactions.filter((row) => map.has(row.entry));

  const deps = collectSecondaryDeps(me, entries, reactions, cache);
  const needCollab = !collabChecked && opening.author === me.id && !opening.unavailable;
  const extra: D1PreparedStatement[] = [];
  const tgtIdx = deps.uncachedTargets.length ? extra.length : -1;
  if (deps.uncachedTargets.length)
    extra.push(r.sql(TARGET_SQL, post.id, JSON.stringify(deps.uncachedTargets)));
  const collabIdx = needCollab ? extra.length : -1;
  if (needCollab) extra.push(r.sql(COLLAB_SQL, post.id, opening.author, r.now));
  const secRes = await cache.fetch(
    { items: deps.itemIds, members: deps.memberIds, handles: deps.handleIds, extra },
    !deps.uncachedTargets.length,
  );
  if (collabIdx >= 0) shared = secRes[collabIdx].results.length > 0;

  const rawTargets = buildRawTargets(
    deps.targetIds,
    cache,
    tgtIdx >= 0 ? secRes[tgtIdx] : undefined,
  );
  const linkVersions: Record<string, number> = {};
  const { bylines, targets } = await resolveTargets(
    r,
    post,
    cache,
    results,
    rawTargets,
    linkVersions,
  );
  const { links, assets } = buildAssetsAndLinks(
    opening,
    replies,
    entries,
    deps.refIds,
    cache,
    bylines,
    targets,
    linkVersions,
  );

  return {
    post,
    opening,
    withoutImages: narrowed.withoutImages,
    matched: narrowed.rows.length,
    assets,
    links,
    linkVersions,
    shared,
    replies,
    through: r.revision,
    reactions,
    bylines,
    targets,
    count: results.filter((row) => row.seq > 1 && !row.unavailable).length,
    previous,
    next,
  };
}
