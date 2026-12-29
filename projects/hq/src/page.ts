import { type Block, elements, type Lead } from "./content.ts";
import { parseRows, type ReadSession, requireThat } from "./database.ts";
import type { Asset } from "./handles.ts";
import { attachment as isAttachment, reference as isReference } from "./projections.ts";
import { discussion, type Link, type Order, type Position } from "./reading.ts";
import type { DriveItem, Entry, Handle, Member, Post, Reaction } from "./records.ts";
import { digest, same } from "./secrets.ts";
import {
  filterCards,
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

export interface PagePreload {
  index: Link[];
  initialEntries?: Entry[];
  reactions?: Reaction[];
  handles?: Handle[];
  cards?: ReplyCardRow[];
}

function firstRefTarget(blocks: Block[]): string | null {
  return blocks.find(isReference)?.data.target ?? null;
}

async function batchEntities(
  r: ReadSession,
  visibleSpaces: string[],
  req: {
    items?: Iterable<string>;
    members?: Iterable<string>;
    handles?: Iterable<string>;
    extra?: D1PreparedStatement[];
  },
  cachedItems: Map<string, DriveItem>,
  cachedMembers: Map<string, Member>,
  handleMap: Map<string, Handle>,
  verify = false,
) {
  const itemIds = [...(req.items ?? [])];
  const memberIds = [...(req.members ?? [])];
  const handleIds = [...(req.handles ?? [])];
  const stmts: D1PreparedStatement[] = [];
  const itemIdx = itemIds.length ? stmts.length : -1;
  if (itemIds.length) {
    stmts.push(
      r.sql(
        `SELECT data FROM current WHERE kind='item' AND removed IS NULL
         AND id IN (SELECT value FROM json_each(?)) AND space IN (SELECT value FROM json_each(?))`,
        JSON.stringify(itemIds),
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
  const handleIdx = handleIds.length ? stmts.length : -1;
  if (handleIds.length) {
    stmts.push(
      r.sql(
        "SELECT data FROM current WHERE kind='handle' AND id IN (SELECT value FROM json_each(?))",
        JSON.stringify(handleIds),
      ),
    );
  }
  const extraStart = stmts.length;
  for (const s of req.extra ?? []) stmts.push(s);
  if (!stmts.length) return [] as D1Result[];
  const wave = await r.batch(stmts, { verify });
  if (itemIdx >= 0) {
    for (const item of parseRows<DriveItem>(wave[itemIdx] as D1Result<{ data: string }>))
      cachedItems.set(item.id, item);
  }
  if (memIdx >= 0) {
    for (const m of parseRows<Member>(wave[memIdx] as D1Result<{ data: string }>))
      cachedMembers.set(m.id, m);
  }
  if (handleIdx >= 0) {
    for (const h of parseRows<Handle>(wave[handleIdx] as D1Result<{ data: string }>))
      handleMap.set(h.id, h);
  }
  return wave.slice(extraStart);
}

async function loadBaseState(
  r: ReadSession,
  post: Post,
  needsNarrow: boolean,
  preloaded?: PagePreload,
) {
  if (preloaded) {
    return {
      results: preloaded.index,
      prefetchedEntries: preloaded.initialEntries,
      postReactions: preloaded.reactions,
      postHandles: preloaded.handles,
      cards: preloaded.cards,
    };
  }
  const stmts: D1PreparedStatement[] = [
    r.sql(
      `SELECT id, seq_num AS seq, json_extract(data,'$.replyTo') AS replyTo,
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
  ];
  const cardsIdx = needsNarrow ? stmts.length : -1;
  if (needsNarrow) {
    const q = replyCardsSql(post.id);
    stmts.push(r.sql(q.sql, ...q.args));
  }
  const wave = await r.batch(stmts);
  return {
    results: wave[0].results as Link[],
    prefetchedEntries: undefined as Entry[] | undefined,
    postReactions: parseRows<Reaction>(wave[1] as D1Result<{ data: string }>),
    postHandles: parseRows<Handle>(wave[2] as D1Result<{ data: string }>),
    cards: cardsIdx >= 0 ? (wave[cardsIdx].results as ReplyCardRow[]) : undefined,
  };
}

function collectNarrowIds(cards: ReplyCardRow[], term: string) {
  const refIds = new Set<string>();
  const mentionIds = new Set<string>();
  const attHandleIds = new Set<string>();
  for (const card of cards) {
    for (const b of JSON.parse(card.blocks) as Block[]) {
      if (isReference(b)) refIds.add(b.data.target);
      else if (isAttachment(b)) attHandleIds.add(b.data.handle);
    }
    if (!term || !card.lead) continue;
    for (const p of JSON.parse(card.lead) as Lead) {
      if (typeof p !== "string" && p.kind === "mention") mentionIds.add(p.member);
    }
  }
  return { refIds, mentionIds, attHandleIds };
}

async function narrowViewRows(
  r: ReadSession,
  post: Post,
  visibleSpaces: string[],
  view: "gallery" | "table",
  filter: string,
  ordered: Position[],
  results: Link[],
  postHandles: Handle[],
  initialCards: ReplyCardRow[] | undefined,
  cachedItems: Map<string, DriveItem>,
  cachedMembers: Map<string, Member>,
) {
  let cards = initialCards;
  if (!cards) {
    const q = replyCardsSql(post.id);
    const [cRes] = await r.batch([r.sql(q.sql, ...q.args)]);
    cards = cRes.results as ReplyCardRow[];
  }
  const { refIds, mentionIds, attHandleIds } = collectNarrowIds(cards, filter.trim());
  const knownHandles = new Map(postHandles.map((h) => [h.id, h]));
  const missingHandles = [...attHandleIds].filter((id) => !knownHandles.has(id));
  await batchEntities(
    r,
    visibleSpaces,
    { items: refIds, members: mentionIds, handles: missingHandles },
    cachedItems,
    cachedMembers,
    knownHandles,
  );
  const narrowNames = Object.fromEntries(
    [...cachedMembers.values()].map((m) => [m.id, { name: m.displayName || m.realName }]),
  );
  return filterCards(
    ordered,
    results,
    cards,
    knownHandles,
    Object.fromEntries(cachedItems),
    narrowNames,
    view,
    filter,
  );
}

async function loadWindowEntries(
  r: ReadSession,
  post: Post,
  neededIds: string[],
  results: Link[],
  prefetchedEntries: Entry[] | undefined,
  existingReactions: Reaction[] | undefined,
  existingHandles: Handle[] | undefined,
) {
  const prefetchedMap = new Map((prefetchedEntries ?? []).map((e) => [e.id, e]));
  const unavailableSet = new Set(results.filter((x) => x.unavailable).map((x) => x.id));
  const missingEntryIds = neededIds.filter(
    (id) => !unavailableSet.has(id) && !prefetchedMap.has(id),
  );
  let postReactions = existingReactions;
  let postHandles = existingHandles;

  const stmts: D1PreparedStatement[] = [];
  const entIdx = missingEntryIds.length ? stmts.length : -1;
  if (missingEntryIds.length) {
    stmts.push(
      r.sql(
        "SELECT data FROM current WHERE kind='entry' AND trashed=0 AND id IN (SELECT value FROM json_each(?))",
        JSON.stringify(missingEntryIds),
      ),
    );
  }
  const reactIdx = !postReactions ? stmts.length : -1;
  if (!postReactions)
    stmts.push(r.sql("SELECT data FROM current WHERE kind='reaction' AND post=?", post.id));
  const handIdx = !postHandles ? stmts.length : -1;
  if (!postHandles) {
    stmts.push(
      r.sql(
        "SELECT data FROM current WHERE kind='handle' AND post=? AND sub_kind='attachment'",
        post.id,
      ),
    );
  }
  if (stmts.length) {
    const eWave = await r.batch(stmts);
    if (entIdx >= 0) {
      for (const e of parseRows<Entry>(eWave[entIdx] as D1Result<{ data: string }>))
        prefetchedMap.set(e.id, e);
    }
    if (reactIdx >= 0)
      postReactions = parseRows<Reaction>(eWave[reactIdx] as D1Result<{ data: string }>);
    if (handIdx >= 0) postHandles = parseRows<Handle>(eWave[handIdx] as D1Result<{ data: string }>);
  }
  const entries = neededIds.flatMap((id) => {
    const e = prefetchedMap.get(id);
    return e && !e.trashed ? [e] : [];
  });
  return {
    entries,
    prefetchedMap,
    postReactions: postReactions ?? [],
    postHandles: postHandles ?? [],
  };
}

type RawTarget = {
  id: string;
  author: string;
  seq: number;
  summary: string;
  lead: Lead;
  refTarget: string | null;
};

function collectCachedTargetDeps(
  targetIds: string[],
  prefetchedMap: Map<string, Entry>,
  cachedMembers: Map<string, Member>,
  cachedItems: Map<string, DriveItem>,
  memberIds: string[],
  uncachedRefIds: string[],
) {
  const extraMembers = new Set<string>();
  for (const id of targetIds) {
    const t = prefetchedMap.get(id);
    if (!t || t.trashed) continue;
    if (!cachedMembers.has(t.author)) extraMembers.add(t.author);
    for (const p of t.lead ?? []) {
      if (typeof p !== "string" && p.kind === "mention" && !cachedMembers.has(p.member))
        extraMembers.add(p.member);
    }
    if (!t.summary && !t.lead) {
      const ref = firstRefTarget(t.blocks);
      if (ref && !cachedItems.has(ref) && !uncachedRefIds.includes(ref)) uncachedRefIds.push(ref);
    }
  }
  for (const m of extraMembers) if (!memberIds.includes(m)) memberIds.push(m);
}

function collectExtraTargetIds(
  rawTargets: RawTarget[],
  cachedMembers: Map<string, Member>,
  cachedItems: Map<string, DriveItem>,
  indexSeqs: Record<string, { seq: number }>,
) {
  const extraMembers = new Set<string>();
  const extraItems = new Set<string>();
  const extraCitations = new Set<string>();
  for (const { author, lead, refTarget } of rawTargets) {
    if (!cachedMembers.has(author)) extraMembers.add(author);
    for (const p of lead) {
      if (typeof p === "string") continue;
      if (p.kind === "mention" && !cachedMembers.has(p.member)) extraMembers.add(p.member);
      if (p.kind === "citation" && !indexSeqs[p.entry]) extraCitations.add(p.entry);
    }
    if (refTarget && !cachedItems.has(refTarget)) extraItems.add(refTarget);
  }
  return { extraMembers, extraItems, extraCitations };
}

async function fetchExtraTargetData(
  r: ReadSession,
  post: Post,
  visibleSpaces: string[],
  ids: ReturnType<typeof collectExtraTargetIds>,
  cachedMembers: Map<string, Member>,
  cachedItems: Map<string, DriveItem>,
  indexSeqs: Record<string, { seq: number }>,
) {
  const extra = ids.extraCitations.size
    ? [
        r.sql(
          "SELECT id, seq_num AS seq FROM current WHERE kind='entry' AND post=? AND trashed=0 AND id IN (SELECT value FROM json_each(?))",
          post.id,
          JSON.stringify([...ids.extraCitations]),
        ),
      ]
    : [];
  const [citRes] = await batchEntities(
    r,
    visibleSpaces,
    { items: ids.extraItems, members: ids.extraMembers, extra },
    cachedItems,
    cachedMembers,
    new Map(),
    true,
  );
  if (citRes) {
    for (const c of citRes.results as { id: string; seq: number }[]) indexSeqs[c.id] = c;
  }
}

async function resolveTargetLeads(
  r: ReadSession,
  post: Post,
  visibleSpaces: string[],
  results: Link[],
  rawTargets: RawTarget[],
  cachedMembers: Map<string, Member>,
  cachedItems: Map<string, DriveItem>,
  linkVersions: Record<string, number>,
) {
  const targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">> = {};
  if (!rawTargets.length) return targets;
  const indexSeqs: Record<string, { seq: number }> = Object.fromEntries(
    results.filter((x) => !x.unavailable).map((x) => [x.id, { seq: x.seq }]),
  );
  const ids = collectExtraTargetIds(rawTargets, cachedMembers, cachedItems, indexSeqs);
  await fetchExtraTargetData(r, post, visibleSpaces, ids, cachedMembers, cachedItems, indexSeqs);
  const nameMap = Object.fromEntries(
    [...cachedMembers.values()].map((m) => [m.id, { name: m.displayName || m.realName }]),
  );
  for (const row of rawTargets) {
    let summary = row.summary;
    if (!summary && row.lead.length) {
      summary = sentence(row.lead, nameMap, indexSeqs);
    } else if (!summary && row.refTarget) {
      const item = cachedItems.get(row.refTarget);
      linkVersions[row.refTarget] = item?.version ?? 0;
      summary = item?.name ?? "此内容不可用";
    }
    targets[row.id] = { id: row.id, author: row.author, seq: row.seq, summary };
  }
  return targets;
}

function buildEntryAssets(entries: Entry[], handleMap: Map<string, Handle>) {
  const entryIdSet = new Set(entries.map((e) => e.id));
  const entryAssets: Record<string, Asset> = {};
  for (const e of entries) {
    for (const block of e.blocks.filter(isAttachment)) {
      const h = handleMap.get(block.data.handle);
      if (h && h.kind === "attachment" && entryIdSet.has(h.owner)) {
        entryAssets[h.id] = { id: h.id, name: h.name, bytes: h.bytes, mime: h.mime };
      }
    }
  }
  return entryAssets;
}

function collectPageDeps(
  me: Member,
  entries: Entry[],
  reactions: Reaction[],
  postHandles: Handle[],
  prefetchedMap: Map<string, Entry>,
  cachedItems: Map<string, DriveItem>,
  cachedMembers: Map<string, Member>,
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
  const uncachedRefIds = refIds.filter((id) => !cachedItems.has(id));
  const memberIds = [
    ...new Set([
      me.id,
      ...reactions.map((row) => row.member),
      ...entries.flatMap((row) => [
        row.author,
        ...elements(row.blocks).flatMap((i) => (i.kind === "mention" ? [i.member] : [])),
      ]),
    ]),
  ].filter((id) => !cachedMembers.has(id));
  const handleMap = new Map(postHandles.map((h) => [h.id, h]));
  const neededHandleIds = [
    ...new Set(entries.flatMap((e) => e.blocks.filter(isAttachment).map((b) => b.data.handle))),
  ].filter((id) => !handleMap.has(id));
  const uncachedTargetIds = targetIds.filter((id) => !prefetchedMap.has(id));
  collectCachedTargetDeps(
    targetIds,
    prefetchedMap,
    cachedMembers,
    cachedItems,
    memberIds,
    uncachedRefIds,
  );
  return {
    targetIds,
    refIds,
    uncachedRefIds,
    memberIds,
    handleMap,
    neededHandleIds,
    uncachedTargetIds,
  };
}

async function fetchSecondaryWave(
  r: ReadSession,
  post: Post,
  visibleSpaces: string[],
  opening: Entry & { unavailable?: boolean },
  checkCollab: boolean,
  deps: ReturnType<typeof collectPageDeps>,
  prefetchedMap: Map<string, Entry>,
  cachedItems: Map<string, DriveItem>,
  cachedMembers: Map<string, Member>,
) {
  const extra: D1PreparedStatement[] = [];
  const tgtIdx = deps.uncachedTargetIds.length ? extra.length : -1;
  if (deps.uncachedTargetIds.length) {
    extra.push(
      r.sql(
        `SELECT id, author, seq_num AS seq, ${staticSummary} AS summary,
         json_extract(data,'$.lead') AS lead,
         CASE WHEN instr(data,'"reference"')>0 THEN json_extract(data,'$.blocks') END AS blocks
         FROM current e WHERE kind='entry' AND post=? AND trashed=0
         AND id IN (SELECT value FROM json_each(?))`,
        post.id,
        JSON.stringify(deps.uncachedTargetIds),
      ),
    );
  }
  const collabIdx = checkCollab ? extra.length : -1;
  if (checkCollab) {
    extra.push(
      r.sql(
        `SELECT 1 FROM current e LEFT JOIN current t ON t.kind='trash' AND t.id=e.id
         WHERE e.kind='entry' AND e.post=? AND e.author!=?
         AND (t.id IS NULL OR t.expires>?) LIMIT 1`,
        post.id,
        opening.author,
        r.now,
      ),
    );
  }
  const extraRes = await batchEntities(
    r,
    visibleSpaces,
    {
      items: deps.uncachedRefIds,
      members: deps.memberIds,
      handles: deps.neededHandleIds,
      extra,
    },
    cachedItems,
    cachedMembers,
    deps.handleMap,
    !deps.uncachedTargetIds.length,
  );
  const shared = checkCollab && collabIdx >= 0 && extraRes[collabIdx].results.length > 0;
  const rawTargets = buildRawTargets(
    deps.targetIds,
    prefetchedMap,
    tgtIdx >= 0 ? extraRes[tgtIdx] : undefined,
  );
  return { shared, rawTargets };
}

function buildRawTargets(
  targetIds: string[],
  prefetchedMap: Map<string, Entry>,
  fetched?: D1Result,
) {
  const rawTargets: RawTarget[] = [];
  for (const id of targetIds) {
    const t = prefetchedMap.get(id);
    if (t && !t.trashed) {
      rawTargets.push({
        id: t.id,
        author: t.author,
        seq: t.seq,
        summary: t.lead ? "" : t.summary,
        lead: t.lead ?? [],
        refTarget: !t.lead && !t.summary ? firstRefTarget(t.blocks) : null,
      });
    }
  }
  if (!fetched) return rawTargets;
  for (const row of fetched.results as {
    id: string;
    author: string;
    seq: number;
    summary: string;
    lead: string | null;
    blocks: string | null;
  }[]) {
    const lead: Lead = !row.summary && row.lead ? JSON.parse(row.lead) : [];
    const refTarget =
      !row.summary && !lead.length && row.blocks
        ? firstRefTarget(JSON.parse(row.blocks) as Block[])
        : null;
    rawTargets.push({
      id: row.id,
      author: row.author,
      seq: row.seq,
      summary: row.summary,
      lead,
      refTarget,
    });
  }
  return rawTargets;
}

function buildBylinesAndLinks(
  opening: Entry & { unavailable?: boolean },
  replies: (Entry & { unavailable?: boolean; group?: number })[],
  refIds: string[],
  cachedMembers: Map<string, Member>,
  cachedItems: Map<string, DriveItem>,
  targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">>,
  linkVersions: Record<string, number>,
) {
  const bylines = Object.fromEntries(
    [...cachedMembers.values()].map((m) => [
      m.id,
      { name: m.displayName || m.realName, active: m.active, avatar: m.avatar },
    ]),
  );
  for (const row of [opening, ...replies]) {
    if (row.lead) row.summary = sentence(row.lead, bylines, targets);
  }
  const links: Record<string, DriveItem> = {};
  for (const id of refIds) {
    const item = cachedItems.get(id);
    if (item) links[id] = item;
    linkVersions[id] = item?.version ?? 0;
  }
  if (!opening.summary) {
    const link = opening.blocks.find(isReference);
    if (link) opening.summary = links[link.data.target]?.name ?? "此内容不可用";
  }
  return { bylines, links };
}

// Batched readPage running over ReadSession: 2 D1 RTTs for default discussion,
// 3 D1 RTTs for gallery/table/cursor/grouped (down from 17-22 serial RTTs).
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

  const base = await loadBaseState(r, post, !!narrowView, preloaded);
  const { results } = base;
  const first = results[0];
  const ordered = discussion(results, query.order ?? "oldest");
  const cachedItems = new Map<string, DriveItem>();
  const cachedMembers = new Map<string, Member>();

  let rows: Position[] = ordered;
  let withoutImages = 0;
  if (narrowView) {
    const narrowed = await narrowViewRows(
      r,
      post,
      visibleSpaces,
      narrowView,
      query.filter ?? "",
      ordered,
      results,
      base.postHandles ?? [],
      base.cards,
      cachedItems,
      cachedMembers,
    );
    rows = narrowed.rows;
    withoutImages = narrowed.withoutImages;
  }

  let target = query.target === first?.id ? undefined : query.target;
  if (refreshing && target) {
    const lost = results.find((row) => row.id === target && row.unavailable);
    if (lost) target = (rows.find((row) => row.seq >= lost.seq) ?? rows.at(-1))?.id;
  }
  const { items, previous, next } = await windowOf(rows, { ...query, target }, key, me.id);
  const neededIds = [
    ...new Set([first?.id, ...items.map((row) => row.id)].filter((x): x is string => !!x)),
  ];
  const { entries, prefetchedMap, postReactions, postHandles } = await loadWindowEntries(
    r,
    post,
    neededIds,
    results,
    base.prefetchedEntries,
    base.postReactions,
    base.postHandles,
  );
  const map = new Map(entries.map((row) => [row.id, row]));
  const opening = map.get(first?.id) ?? placeholder(post, 1);
  const replies = items.map((row) => ({
    ...(map.get(row.id) ?? placeholder(post, row.seq, row.id)),
    group: row.group,
  }));
  const reactions = postReactions.filter((row) => map.has(row.entry));
  const deps = collectPageDeps(
    me,
    entries,
    reactions,
    postHandles,
    prefetchedMap,
    cachedItems,
    cachedMembers,
  );
  const { shared, rawTargets } = await fetchSecondaryWave(
    r,
    post,
    visibleSpaces,
    opening,
    opening.author === me.id && !opening.unavailable,
    deps,
    prefetchedMap,
    cachedItems,
    cachedMembers,
  );

  const linkVersions: Record<string, number> = {};
  const targets = await resolveTargetLeads(
    r,
    post,
    visibleSpaces,
    results,
    rawTargets,
    cachedMembers,
    cachedItems,
    linkVersions,
  );
  const { bylines, links } = buildBylinesAndLinks(
    opening,
    replies,
    deps.refIds,
    cachedMembers,
    cachedItems,
    targets,
    linkVersions,
  );

  return {
    post,
    opening,
    withoutImages,
    matched: rows.length,
    assets: buildEntryAssets(entries, deps.handleMap),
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
