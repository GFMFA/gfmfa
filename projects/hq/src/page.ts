import { elements, type Lead } from "./content.ts";
import { parseRows, type ReadSession, requireThat } from "./database.ts";
import type { Asset } from "./handles.ts";
import { attachment as isAttachment, reference as isReference } from "./projections.ts";
import { discussion, type Link, type Order, type Position } from "./reading.ts";
import type { DriveItem, Entry, Handle, Member, Post, Reaction } from "./records.ts";
import { digest, same } from "./secrets.ts";
import {
  bylinesOf,
  filterCards,
  leadRefs,
  metaCols,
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
  initialEntries: Entry[];
  reactions: Reaction[];
  handles: Handle[];
  cards?: ReplyCardRow[];
}

export const COLLAB_SQL = `SELECT 1 FROM current e LEFT JOIN current t ON t.kind='trash' AND t.id=e.id
  WHERE e.kind='entry' AND e.post=? AND e.author!=? AND (t.id IS NULL OR t.expires>?) LIMIT 1`;

const TARGET_SQL = `SELECT id, author, seq_num AS seq, ${staticSummary} AS summary,
  json_extract(data,'$.lead') AS lead, ${metaCols("data", ["reference"])}
  FROM current e WHERE kind='entry' AND post=? AND trashed=0 AND id IN (SELECT value FROM json_each(?))`;

const pageSize = 30;

export function postBaseStmts(
  r: ReadSession,
  postId: string,
  {
    narrowView,
    defaultOldest = false,
    maxSeq,
  }: { narrowView?: "gallery" | "table"; defaultOldest?: boolean; maxSeq?: number },
) {
  const stmts = [
    r.sql(
      `SELECT id, seq_num AS seq, reply_to AS replyTo, (kind='anchor' OR trashed=1) AS unavailable
       FROM current WHERE kind IN ('entry','anchor') AND post=?${maxSeq !== undefined ? " AND seq_num<=?" : ""} ORDER BY seq_num`,
      ...(maxSeq !== undefined ? [postId, maxSeq] : [postId]),
    ),
    r.sql("SELECT data FROM current WHERE kind='reaction' AND post=?", postId),
    r.sql(
      "SELECT data FROM current WHERE kind='handle' AND post=? AND sub_kind='attachment'",
      postId,
    ),
    r.sql(
      defaultOldest
        ? "SELECT data FROM current WHERE kind='entry' AND post=? AND trashed=0 ORDER BY seq_num LIMIT 31"
        : "SELECT data FROM current WHERE kind='entry' AND post=? AND seq_num=1 AND trashed=0",
      postId,
    ),
  ];
  if (narrowView) {
    const q = replyCardsSql(postId, narrowView === "table");
    stmts.push(r.sql(q.sql, ...q.args));
  }
  return stmts;
}

export function parsePostBase(
  wave: D1Result[],
  offset: number,
  maxSeq: number,
  hasCards: boolean,
): PagePreload {
  const index = (
    wave[offset].results as { id: string; seq: number; replyTo?: string; unavailable: number }[]
  )
    .filter((row) => row.seq <= maxSeq)
    .map((row) => ({ ...row, unavailable: Boolean(row.unavailable) }));
  return {
    index,
    reactions: parseRows<Reaction>(wave[offset + 1]),
    handles: parseRows<Handle>(wave[offset + 2]),
    initialEntries: parseRows<Entry>(wave[offset + 3]),
    cards: hasCards ? (wave[offset + 4].results as ReplyCardRow[]) : undefined,
  };
}

async function windowOf(rows: Position[], query: Query, key: string, member: string) {
  const order = query.order ?? "oldest";
  const sign = (v: string) =>
    digest(key, "page", member, query.id, query.view ?? "discussion", order, query.filter ?? "", v);
  const encode = async (row: Position, side: string) => {
    const v = `${side}.${row.group}.${row.seq}`;
    return btoa(`${v}.${await sign(v)}`);
  };
  let start = 0;
  let end = pageSize;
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
    requireThat(same(tag ?? "", await sign(`${side}.${group}.${seq}`)));
    const dir = order === "newest" ? -1 : 1;
    const delta = (row: Position) => dir * (row.group - Number(group) || row.seq - Number(seq));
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
    previous: start > 0 && items.length ? await encode(items[0], "before") : undefined,
    next:
      end < rows.length && items.length
        ? await encode(items[items.length - 1], "after")
        : undefined,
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

type RawTargetRow = {
  id: string;
  author: string;
  seq: number;
  summary: string;
  lead: string | null;
  meta: string | null;
  blocks: string | null;
};

// Deep batched loader for readPage: caches fetched rows across D1 waves so default
// discussion completes in 2 RTTs and grouped/gallery/table in 3-4 RTTs.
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
    ) => {
      const missing = [...new Set(ids ?? [])].filter((id) => !map.has(id));
      if (!missing.length) return;
      stmts.push(build(missing));
      fillers.push((res) => {
        for (const row of parseRows<T>(res)) map.set(row.id, row);
      });
    };
    add(req.items, this.items, (ids) =>
      this.r.inStmt(
        "item",
        ids,
        "removed IS NULL AND space IN (SELECT value FROM json_each(?))",
        JSON.stringify(this.visibleSpaces),
      ),
    );
    add(req.members, this.members, (ids) => this.r.inStmt("member", ids));
    add(req.handles, this.handles, (ids) => this.r.inStmt("handle", ids));
    add(req.entries, this.entries, (ids) => this.r.inStmt("entry", ids, "trashed=0"));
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
    initial?: ReplyCardRow[],
  ) {
    let cards = initial;
    if (!cards) {
      const q = replyCardsSql(this.post.id, view === "table");
      cards = (await this.r.batch([this.r.sql(q.sql, ...q.args)]))[0].results as ReplyCardRow[];
    }
    const items = new Set<string>();
    const members = new Set<string>();
    const handles = new Set<string>();
    for (const card of cards) {
      const meta = parseEntryMeta(card.meta, card.blocks, false);
      for (const id of meta.links) items.add(id);
      for (const id of meta.attachments) handles.add(id);
      if (filter.trim() && card.lead) {
        for (const m of leadRefs(JSON.parse(card.lead) as Lead).mentions) members.add(m);
      }
    }
    await this.fetch({ items, members, handles });
    return filterCards(
      ordered,
      this.results,
      cards,
      this.handles,
      Object.fromEntries(this.items),
      bylinesOf(this.members.values()),
      view,
      filter,
    );
  }

  // Coalesce replyTo targets (known from index) and collab check into window-entry fetch.
  async loadWindow(neededIds: string[], firstId: string | undefined) {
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
                "SELECT id, seq_num AS seq FROM current WHERE kind='entry' AND post=? AND trashed=0 AND id IN (SELECT value FROM json_each(?))",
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
    for (const row of (tgtIdx >= 0 ? secRes[tgtIdx].results : []) as RawTargetRow[]) {
      const lead: Lead = !row.summary && row.lead ? JSON.parse(row.lead) : [];
      const refTarget =
        !row.summary && !lead.length
          ? (parseEntryMeta(row.meta, row.blocks, false).links[0] ?? null)
          : null;
      deps.rawTargets.push({ ...row, lead, refTarget });
    }
    return { shared, refIds: deps.refIds, rawTargets: deps.rawTargets };
  }
}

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
  const base =
    preloaded ??
    parsePostBase(
      await r.batch(postBaseStmts(r, post.id, { narrowView, maxSeq: post.last })),
      0,
      post.last,
      !!narrowView,
    );
  const loader = new PageLoader(r, me, post, visibleSpaces, base);
  const results = base.index;
  const first = results[0];
  const ordered = discussion(results, query.order ?? "oldest");
  const narrowed = narrowView
    ? await loader.narrow(ordered, narrowView, query.filter ?? "", base.cards)
    : { rows: ordered, withoutImages: 0 };

  let target = query.target === first?.id ? undefined : query.target;
  const lost =
    refreshing && target ? results.find((row) => row.id === target && row.unavailable) : undefined;
  if (lost) target = (narrowed.rows.find((row) => row.seq >= lost.seq) ?? narrowed.rows.at(-1))?.id;
  const { items, previous, next } = await windowOf(narrowed.rows, { ...query, target }, key, me.id);
  const neededIds = [
    ...new Set([first?.id, ...items.map((row) => row.id)].filter((x): x is string => !!x)),
  ];

  const win = await loader.loadWindow(neededIds, first?.id);
  const entries = neededIds.flatMap((id) => {
    const e = loader.entries.get(id);
    return e && !e.trashed ? [e] : [];
  });
  const map = new Map(entries.map((row) => [row.id, row]));
  const opening = map.get(first?.id) ?? placeholder(post, 1);
  const replies = items.map((row) => ({
    ...(map.get(row.id) ?? placeholder(post, row.seq, row.id)),
    group: row.group,
  }));
  const reactions = base.reactions.filter((row) => map.has(row.entry));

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
