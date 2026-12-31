import { type Block, elements, type Lead } from "./content.ts";
import {
  type DriveItemRow,
  MEMBER_COLS,
  type MemberRow,
  type ReadSession,
  requireThat,
  toDriveItem,
  toMember,
} from "./database.ts";
import { type Asset, HANDLE_COLS, type HandleRow, toHandle } from "./handles.ts";
import { attachment as isAttachment, reference as isReference } from "./projections.ts";
import { discussion, type Link, type Order, type Position } from "./reading.ts";
import type { DriveItem, Entry, EntryMeta, Handle, Member, Post, Reaction } from "./records.ts";
import {
  bylinesOf,
  filterReplies,
  leadRefs,
  parseEntryMeta,
  type ReplySummaryRow,
  replySummarySql,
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

export interface EntryRow {
  id: string;
  post_id: string;
  space_id: string;
  seq: number;
  author_id: string;
  reply_to_id: string | null;
  title: string;
  blocks: string;
  summary: string;
  lead: string | null;
  meta: string | null;
  created_at: number;
  published_at: number;
  edited_at: number | null;
  version: number;
  trashed: number;
  quiet_through: number;
}

export const ENTRY_COLS = `id, post_id, space_id, seq, author_id, reply_to_id, title, blocks,
  summary, lead, meta, created_at, published_at, edited_at, version, trashed, quiet_through`;

export function toEntry(row: EntryRow): Entry {
  return {
    id: row.id,
    post: row.post_id,
    space: row.space_id,
    seq: row.seq,
    author: row.author_id,
    replyTo: row.reply_to_id ?? undefined,
    title: row.title,
    blocks: JSON.parse(row.blocks) as Block[],
    summary: row.summary,
    lead: row.lead ? (JSON.parse(row.lead) as Lead) : undefined,
    meta: row.meta ? (JSON.parse(row.meta) as EntryMeta) : undefined,
    created: row.created_at,
    published: row.published_at,
    edited: row.edited_at ?? undefined,
    version: row.version,
    trashed: Boolean(row.trashed) || undefined,
    quietThrough: row.quiet_through || undefined,
  };
}

export interface ReactionRow {
  entry_id: string;
  member_id: string;
  symbol: string;
  post_id: string;
  space_id: string;
}

export function toReaction(row: ReactionRow): Reaction {
  return {
    id: `${row.entry_id}:${row.member_id}:${row.symbol}`,
    entry: row.entry_id,
    member: row.member_id,
    symbol: row.symbol,
    post: row.post_id,
    space: row.space_id,
  };
}

export interface PagePreload {
  index: Link[];
  totalReplies?: number;
  initialEntries: Entry[];
  reactions: Reaction[];
  handles: Handle[];
  cards?: ReplySummaryRow[];
}

export const COLLAB_SQL = `SELECT 1 FROM entries e
LEFT JOIN trash_posts t ON t.id = e.id
WHERE e.post_id = ? AND e.author_id != ? AND (t.id IS NULL OR t.expires_at > ?)
LIMIT 1`;

const TARGET_SQL = `SELECT e.id, e.author_id AS author, e.seq, ${staticSummary} AS summary, e.lead, e.meta
FROM entries e
WHERE e.post_id = ? AND e.trashed = 0 AND e.id IN (SELECT value FROM json_each(?))`;

const pageSize = 30;
// 25,000 UUIDs occupy 975,001 bytes as a JSON array, below D1's 2 MB value limit.
const idsPerQuery = 25_000;

// A retracted opening still gets a placeholder. It must not consume a reply slot.
const FIRST_PAGE_SQL = `FROM entries WHERE post_id = ?1 AND trashed = 0 ORDER BY seq
  LIMIT ${pageSize} + EXISTS(SELECT 1 FROM entries WHERE post_id = ?1 AND seq = 1 AND trashed = 0)`;

interface BaseOptions {
  narrowView?: "gallery" | "table";
  defaultOldest?: boolean;
  maxSeq?: number;
}

export function postBaseStmts(
  r: ReadSession,
  postId: string,
  { narrowView, defaultOldest, maxSeq }: BaseOptions,
) {
  if (defaultOldest) {
    return [
      r.sql(`SELECT ${ENTRY_COLS} ${FIRST_PAGE_SQL}`, postId),
      // Probe by Post first so discussions without reactions skip the second page lookup.
      r.sql(
        `SELECT entry_id, member_id, symbol, post_id, space_id FROM reactions
         WHERE EXISTS (SELECT 1 FROM reactions WHERE post_id = ?1)
           AND entry_id IN (SELECT id ${FIRST_PAGE_SQL}) ORDER BY rowid`,
        postId,
      ),
      r.sql(
        `SELECT (SELECT count(*) FROM entries WHERE post_id = ?1 AND trashed = 1)
              + (SELECT count(*) FROM entry_anchors WHERE post_id = ?1) AS removed`,
        postId,
      ),
    ];
  }
  const limitClause = maxSeq !== undefined ? " AND seq <= ?" : "";
  const indexArgs = maxSeq !== undefined ? [postId, maxSeq, postId, maxSeq] : [postId, postId];
  const stmts = [
    r.sql(
      `SELECT id, seq, reply_to_id AS replyTo, trashed AS unavailable
       FROM entries WHERE post_id = ?${limitClause}
       UNION ALL
       SELECT id, seq, reply_to_id AS replyTo, 1 AS unavailable
       FROM entry_anchors WHERE post_id = ?${limitClause}
       ORDER BY seq`,
      ...indexArgs,
    ),
    r.sql(
      "SELECT entry_id, member_id, symbol, post_id, space_id FROM reactions WHERE post_id = ?",
      postId,
    ),
    r.sql(`SELECT ${HANDLE_COLS} FROM handles WHERE post_id = ? AND kind = 'attachment'`, postId),
    r.sql(
      `SELECT ${ENTRY_COLS} FROM entries WHERE post_id = ? AND seq = 1 AND trashed = 0`,
      postId,
    ),
  ];
  if (narrowView) {
    const q = replySummarySql(postId);
    stmts.push(r.sql(q.sql, ...q.args));
  }
  return stmts;
}

export function parsePostBase(
  wave: D1Result[],
  offset: number,
  maxSeq: number,
  { narrowView, defaultOldest }: BaseOptions,
): PagePreload {
  const reactions = (wave[offset + 1].results as ReactionRow[]).map(toReaction);
  if (defaultOldest) {
    const initialEntries = (wave[offset].results as EntryRow[]).map(toEntry);
    const { removed } = wave[offset + 2].results[0] as { removed: number };
    // Sequence numbers are never reused. Each missing Entry is in Trash or has a purge anchor.
    const totalReplies = maxSeq - removed - Number(initialEntries[0]?.seq === 1);
    return { index: initialEntries, initialEntries, reactions, handles: [], totalReplies };
  }
  const index = (
    wave[offset].results as {
      id: string;
      seq: number;
      replyTo: string | null;
      unavailable: number;
    }[]
  )
    .filter((row) => row.seq <= maxSeq)
    .map((row) => ({
      id: row.id,
      seq: row.seq,
      replyTo: row.replyTo ?? undefined,
      unavailable: Boolean(row.unavailable),
    }));
  return {
    index,
    reactions,
    handles: (wave[offset + 2].results as HandleRow[]).map(toHandle),
    initialEntries: (wave[offset + 3].results as EntryRow[]).map(toEntry),
    cards: narrowView ? (wave[offset + 4].results as ReplySummaryRow[]) : undefined,
  };
}

function windowOf(rows: Position[], query: Query, total: number) {
  const view = query.view ?? "discussion";
  const order = query.order ?? "oldest";
  const filter = query.filter ?? "";
  const encode = (row: Position, side: "before" | "after") =>
    btoa(encodeURIComponent(JSON.stringify([view, order, filter, side, row.group, row.seq])));
  let start = 0;
  let end = pageSize;
  if (query.target) {
    const at = rows.findIndex((row) => row.id === query.target);
    requireThat(at !== -1);
    start = Math.max(0, Math.min(at - 15, rows.length - pageSize));
    end = start + pageSize;
  } else if (query.cursor) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeURIComponent(atob(query.cursor)));
    } catch {
      requireThat(false);
    }
    requireThat(
      Array.isArray(parsed) &&
        parsed.length === 6 &&
        parsed[0] === view &&
        parsed[1] === order &&
        parsed[2] === filter &&
        (parsed[3] === "before" || parsed[3] === "after") &&
        Number.isInteger(parsed[4]) &&
        Number.isInteger(parsed[5]),
    );
    const side = parsed[3] as "before" | "after";
    const group = parsed[4] as number;
    const seq = parsed[5] as number;
    const dir = order === "newest" ? -1 : 1;
    const delta = (row: Position) => dir * (row.group - group || row.seq - seq);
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
  return {
    items,
    previous: start > 0 && items.length ? encode(items[0], "before") : undefined,
    next: end < total && items.length ? encode(items[items.length - 1], "after") : undefined,
  };
}

const placeholder = (post: Post, seq: number, id = ""): Entry => ({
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
});

const firstRef = (e: Entry) =>
  e.meta?.links?.[0] ?? e.blocks.find(isReference)?.data.target ?? null;

type RawTarget = {
  id: string;
  author: string;
  seq: number;
  summary: string;
  lead: Lead;
  refTarget: string | null;
};

class PageLoader {
  items = new Map<string, DriveItem>();
  members = new Map<string, Member>();
  handles = new Map<string, Handle>();
  entries = new Map<string, Entry>();
  r: ReadSession;
  me: Member;
  post: Post;
  visibleSpaces: string[];
  results: Link[];

  constructor(r: ReadSession, me: Member, post: Post, visibleSpaces: string[], base: PagePreload) {
    this.r = r;
    this.me = me;
    this.post = post;
    this.visibleSpaces = visibleSpaces;
    this.results = base.index;
    for (const h of base.handles) this.handles.set(h.id, h);
    for (const e of base.initialEntries) this.entries.set(e.id, e);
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
    const add = <T extends { id: string }>(
      ids: Iterable<string> | undefined,
      map: Map<string, T>,
      build: (missing: string[]) => D1PreparedStatement,
      parse: (res: D1Result) => T[],
    ) => {
      const missing = [...new Set(ids ?? [])].filter((id) => !map.has(id));
      const fill = (res: D1Result) => {
        for (const row of parse(res)) map.set(row.id, row);
      };
      for (let start = 0; start < missing.length; start += idsPerQuery) {
        stmts.push(build(missing.slice(start, start + idsPerQuery)));
        fillers.push(fill);
      }
    };
    add(
      req.items,
      this.items,
      (ids) => this.r.itemsIn(ids, this.visibleSpaces),
      (res) => (res.results as DriveItemRow[]).map(toDriveItem),
    );
    add(
      req.members,
      this.members,
      (ids) =>
        this.r.sql(
          `SELECT ${MEMBER_COLS} FROM members WHERE id IN (SELECT value FROM json_each(?))`,
          JSON.stringify(ids),
        ),
      (res) => (res.results as MemberRow[]).map(toMember),
    );
    add(
      req.handles,
      this.handles,
      (ids) =>
        this.r.sql(
          `SELECT ${HANDLE_COLS} FROM handles WHERE id IN (SELECT value FROM json_each(?))`,
          JSON.stringify(ids),
        ),
      (res) => (res.results as HandleRow[]).map(toHandle),
    );
    add(
      req.entries,
      this.entries,
      (ids) =>
        this.r.sql(
          `SELECT ${ENTRY_COLS} FROM entries WHERE trashed = 0 AND id IN (SELECT value FROM json_each(?))`,
          JSON.stringify(ids),
        ),
      (res) => (res.results as EntryRow[]).map(toEntry),
    );
    const extraStart = stmts.length;
    stmts.push(...(req.extra ?? []));
    if (!stmts.length) return [] as D1Result[];
    const wave = await this.r.batch(stmts, { verify });
    for (let i = 0; i < fillers.length; i++) fillers[i](wave[i]);
    return wave.slice(extraStart);
  }

  async narrow(
    ordered: Position[],
    view: "gallery" | "table",
    filter: string,
    cards?: ReplySummaryRow[],
  ) {
    let rows = cards;
    if (!rows) {
      const q = replySummarySql(this.post.id);
      rows = (await this.r.batch([this.r.sql(q.sql, ...q.args)]))[0].results as ReplySummaryRow[];
    }
    const items = new Set<string>();
    const members = new Set<string>();
    const handles = new Set<string>();
    for (const card of rows) {
      const meta = parseEntryMeta(card.meta, false);
      for (const id of meta.links) items.add(id);
      for (const id of meta.attachments) handles.add(id);
      if (filter.trim() && card.lead) {
        for (const m of leadRefs(JSON.parse(card.lead) as Lead).mentions) members.add(m);
      }
    }
    await this.fetch({ items, members, handles });
    return filterReplies(
      ordered,
      this.results,
      rows,
      this.handles,
      Object.fromEntries(this.items),
      bylinesOf(this.members.values()),
      view,
      filter,
    );
  }

  async loadWindow(neededIds: string[], firstId?: string) {
    const unavailable = new Set(this.results.filter((x) => x.unavailable).map((x) => x.id));
    const missing = neededIds.filter((id) => !unavailable.has(id) && !this.entries.has(id));
    if (!missing.length) return { shared: false, collabChecked: false };
    const indexById = new Map(this.results.map((x) => [x.id, x]));
    const replyTargets = neededIds
      .map((id) => indexById.get(id)?.replyTo)
      .filter((id): id is string => !!id && !unavailable.has(id) && !this.entries.has(id));
    const openPre = firstId ? this.entries.get(firstId) : undefined;
    const collabAuthor =
      openPre && openPre.author === this.me.id && !openPre.unavailable ? openPre.author : undefined;
    const extraRes = await this.fetch({
      entries: [...missing, ...replyTargets],
      extra: collabAuthor ? [this.r.sql(COLLAB_SQL, this.post.id, collabAuthor, this.r.now)] : [],
    });
    return {
      shared: !!collabAuthor && extraRes[0].results.length > 0,
      collabChecked: !!collabAuthor,
    };
  }

  collectDeps(entries: Entry[], reactions: Reaction[]) {
    const targetIds = [
      ...new Set(
        entries.flatMap((e) => [
          ...(e.replyTo ? [e.replyTo] : []),
          ...elements(e.blocks).flatMap((i) => (i.kind === "citation" ? [i.entry] : [])),
        ]),
      ),
    ];
    const refIds = [
      ...new Set(entries.flatMap((e) => e.blocks.filter(isReference).map((b) => b.data.target))),
    ];
    const memberIds = new Set<string>([
      this.me.id,
      ...reactions.map((x) => x.member),
      ...entries.flatMap((e) => [
        e.author,
        ...elements(e.blocks).flatMap((i) => (i.kind === "mention" ? [i.member] : [])),
      ]),
    ]);
    const itemIds = new Set<string>(refIds);
    const rawTargets: RawTarget[] = [];
    const uncached: string[] = [];
    for (const id of targetIds) {
      const t = this.entries.get(id);
      if (!t) {
        uncached.push(id);
        continue;
      }
      if (t.trashed) continue;
      const lead = t.lead ?? [];
      const refTarget = !t.lead && !t.summary ? firstRef(t) : null;
      memberIds.add(t.author);
      for (const m of leadRefs(lead).mentions) memberIds.add(m);
      if (refTarget) itemIds.add(refTarget);
      rawTargets.push({
        id: t.id,
        author: t.author,
        seq: t.seq,
        summary: t.lead ? "" : t.summary,
        lead,
        refTarget,
      });
    }
    const handleIds = entries.flatMap((e) =>
      e.blocks.filter(isAttachment).map((b) => b.data.handle),
    );
    return { refIds, memberIds, itemIds, handleIds, rawTargets, uncached };
  }

  async resolveTargets(rawTargets: RawTarget[], linkVersions: Record<string, number>) {
    const indexSeqs: Record<string, { seq: number }> = Object.fromEntries(
      this.results.filter((x) => !x.unavailable).map((x) => [x.id, { seq: x.seq }]),
    );
    const extraMembers = new Set<string>();
    const extraItems = new Set<string>();
    const extraCitations = new Set<string>();
    for (const t of rawTargets) {
      extraMembers.add(t.author);
      const refs = leadRefs(t.lead);
      for (const m of refs.mentions) extraMembers.add(m);
      for (const c of refs.citations) if (!indexSeqs[c]) extraCitations.add(c);
      if (t.refTarget) extraItems.add(t.refTarget);
    }
    const [citRes] = await this.fetch(
      {
        items: extraItems,
        members: extraMembers,
        extra: extraCitations.size
          ? [
              this.r.sql(
                "SELECT id, seq FROM entries WHERE post_id = ? AND trashed = 0 AND id IN (SELECT value FROM json_each(?))",
                this.post.id,
                JSON.stringify([...extraCitations]),
              ),
            ]
          : [],
      },
      true,
    );
    for (const c of (citRes?.results ?? []) as { id: string; seq: number }[]) indexSeqs[c.id] = c;
    const bylines = bylinesOf(this.members.values());
    const targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">> = {};
    for (const row of rawTargets) {
      let summary = row.summary;
      if (!summary && row.lead.length) summary = sentence(row.lead, bylines, indexSeqs);
      else if (!summary && row.refTarget) {
        const item = this.items.get(row.refTarget);
        linkVersions[row.refTarget] = item?.version ?? 0;
        summary = item?.name ?? "此内容不可用";
      }
      targets[row.id] = { id: row.id, author: row.author, seq: row.seq, summary };
    }
    return { bylines, targets };
  }

  packPayload(
    opening: Entry,
    replies: Entry[],
    entries: Entry[],
    refIds: string[],
    bylines: Record<string, { name: string; active: boolean; avatar?: string }>,
    targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">>,
    linkVersions: Record<string, number>,
  ) {
    for (const row of [opening, ...replies]) {
      if (row.lead) row.summary = sentence(row.lead, bylines, targets);
    }
    const links: Record<string, DriveItem> = {};
    for (const id of refIds) {
      const item = this.items.get(id);
      if (item) links[id] = item;
      linkVersions[id] = item?.version ?? 0;
    }
    if (!opening.summary) {
      const link = opening.blocks.find(isReference);
      if (link) opening.summary = links[link.data.target]?.name ?? "此内容不可用";
    }
    const owners = new Set(entries.map((e) => e.id));
    const assets: Record<string, Asset> = {};
    for (const e of entries) {
      for (const block of e.blocks.filter(isAttachment)) {
        const h = this.handles.get(block.data.handle);
        if (h?.kind === "attachment" && owners.has(h.owner))
          assets[h.id] = { id: h.id, name: h.name, bytes: h.bytes, mime: h.mime };
      }
    }
    return { links, assets };
  }

  async loadSecondary(
    opening: Entry,
    entries: Entry[],
    reactions: Reaction[],
    win: { shared: boolean; collabChecked: boolean },
  ) {
    const deps = this.collectDeps(entries, reactions);
    const needCollab = !win.collabChecked && opening.author === this.me.id && !opening.unavailable;
    const extra: D1PreparedStatement[] = [];
    const tgtIdx = deps.uncached.length
      ? extra.push(this.r.sql(TARGET_SQL, this.post.id, JSON.stringify(deps.uncached))) - 1
      : -1;
    const collabIdx = needCollab
      ? extra.push(this.r.sql(COLLAB_SQL, this.post.id, opening.author, this.r.now)) - 1
      : -1;
    const secRes = await this.fetch(
      { items: deps.itemIds, members: deps.memberIds, handles: deps.handleIds, extra },
      !deps.uncached.length,
    );
    const shared = collabIdx >= 0 ? secRes[collabIdx].results.length > 0 : win.shared;
    type Row = Omit<RawTarget, "lead" | "refTarget"> & {
      lead: string | null;
      meta: string | null;
    };
    for (const row of (tgtIdx >= 0 ? secRes[tgtIdx].results : []) as Row[]) {
      const lead: Lead = !row.summary && row.lead ? JSON.parse(row.lead) : [];
      const refTarget =
        !row.summary && !lead.length ? (parseEntryMeta(row.meta, false).links[0] ?? null) : null;
      deps.rawTargets.push({ ...row, lead, refTarget });
    }
    return { shared, refIds: deps.refIds, rawTargets: deps.rawTargets };
  }
}

export async function readPage(
  r: ReadSession,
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
  const base =
    preloaded ??
    parsePostBase(
      await r.batch(postBaseStmts(r, post.id, { narrowView, maxSeq: post.last })),
      0,
      post.last,
      { narrowView },
    );
  const loader = new PageLoader(r, me, post, visibleSpaces, base);
  const results = base.index;
  const first = results[0]?.seq === 1 ? results[0] : undefined;
  const ordered = discussion(results, query.order ?? "oldest");
  const narrowed = narrowView
    ? await loader.narrow(ordered, narrowView, query.filter ?? "", base.cards)
    : { rows: ordered, withoutImages: 0 };

  let target = query.target === first?.id ? undefined : query.target;
  const lost =
    refreshing && target ? results.find((row) => row.id === target && row.unavailable) : undefined;
  if (lost) target = (narrowed.rows.find((row) => row.seq >= lost.seq) ?? narrowed.rows.at(-1))?.id;
  const matched = base.totalReplies ?? narrowed.rows.length;
  const { items, previous, next } = windowOf(narrowed.rows, { ...query, target }, matched);
  const neededIds = [
    ...new Set([first?.id, ...items.map((row) => row.id)].filter((x): x is string => !!x)),
  ];

  const win = await loader.loadWindow(neededIds, first?.id);
  const entries = neededIds.flatMap((id) => {
    const e = loader.entries.get(id);
    return e && !e.trashed ? [e] : [];
  });
  const map = new Map(entries.map((row) => [row.id, row]));
  const opening = (first && map.get(first.id)) ?? placeholder(post, 1);
  const replies = items.map((row) => ({
    ...(map.get(row.id) ?? placeholder(post, row.seq, row.id)),
    group: row.group,
  }));
  const reactions = base.reactions.filter((row) => row.post === post.id && map.has(row.entry));

  const { shared, refIds, rawTargets } = await loader.loadSecondary(
    opening,
    entries,
    reactions,
    win,
  );
  const linkVersions: Record<string, number> = {};
  const { bylines, targets } = await loader.resolveTargets(rawTargets, linkVersions);
  const { links, assets } = loader.packPayload(
    opening,
    replies,
    entries,
    refIds,
    bylines,
    targets,
    linkVersions,
  );
  return {
    post,
    opening,
    withoutImages: narrowed.withoutImages,
    matched,
    assets,
    links,
    linkVersions,
    shared,
    replies,
    through: r.revision,
    reactions,
    bylines,
    targets,
    count: base.totalReplies ?? results.filter((row) => row.seq > 1 && !row.unavailable).length,
    previous,
    next,
  };
}
