import { elements } from "./content.ts";
import { type Change, requireThat } from "./database.ts";
import { resolveItems } from "./drive.ts";
import { assets } from "./handles.ts";
import { reference as isReference } from "./projections.ts";
import { discussion, type Link, type Order, type Position } from "./reading.ts";
import type { Entry, Member, Post } from "./records.ts";
import { digest, same } from "./secrets.ts";
import { collaborative } from "./trash.ts";
import { labelReferences, narrow, sentence, staticSummary } from "./view-index.ts";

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

async function references(tx: Change, me: Member, post: string, all: Entry[]) {
  const ids = all.flatMap((row) => [
    ...(row.replyTo ? [row.replyTo] : []),
    ...elements(row.blocks).flatMap((i) => (i.kind === "citation" ? [i.entry] : [])),
  ]);
  const targets: Record<string, Pick<Entry, "author" | "id" | "seq" | "summary">> = {};
  if (!ids.length) return { targets, linkVersions: {} as Record<string, number> };
  const { results } = await tx
    .sql(
      `SELECT id,json_extract(data,'$.author') AS author,json_extract(data,'$.seq') AS seq,
   ${staticSummary} AS summary FROM current e WHERE kind='entry'
   AND json_extract(data,'$.post')=? AND NOT coalesce(json_extract(data,'$.trashed'),0)
   AND id IN (SELECT value FROM json_each(?))`,
      post,
      JSON.stringify(ids),
    )
    .all<Pick<Entry, "author" | "id" | "seq" | "summary">>();
  const linkVersions = await labelReferences(tx, me, results);
  for (const row of results) targets[row.id] = row;
  return { targets, linkVersions };
}

export async function identify(
  tx: Change,
  me: Member,
  post: string,
  entries: Entry[],
  additional: string[] = [],
) {
  const { targets, linkVersions } = await references(tx, me, post, entries);
  const people = entries.flatMap((row) => [
    row.author,
    ...elements(row.blocks).flatMap((i) => (i.kind === "mention" ? [i.member] : [])),
  ]);
  people.push(...additional, ...Object.values(targets).map((row) => row.author));
  const authors = await tx.list(
    "member",
    "id IN (SELECT value FROM json_each(?))",
    JSON.stringify([...new Set(people)]),
  );
  const bylines = Object.fromEntries(
    authors.map((m) => [
      m.id,
      { name: m.displayName || m.realName, active: m.active, avatar: m.avatar },
    ]),
  );
  return { targets, bylines, linkVersions };
}

export async function page(
  tx: Change,
  key: string,
  me: Member,
  post: Post,
  query: Query,
  refreshing = false,
) {
  const { results } = await tx
    .sql(
      `SELECT id,json_extract(data,'$.seq') AS seq,json_extract(data,'$.replyTo') AS replyTo,
    (kind='anchor' OR coalesce(json_extract(data,'$.trashed'),0)) AS unavailable FROM current
    WHERE kind IN ('entry','anchor') AND json_extract(data,'$.post')=? AND json_extract(data,'$.seq')<=? ORDER BY seq`,
      post.id,
      post.last,
    )
    .all<Link>();
  const first = results[0];
  requireThat(query.order !== "grouped" || !query.view || query.view === "discussion");
  const ordered = discussion(results, query.order ?? "oldest");
  const { rows, withoutImages } = await narrow(
    tx,
    me,
    post.id,
    ordered,
    results,
    query.view,
    query.filter,
  );
  let target = query.target === first?.id ? undefined : query.target;
  if (refreshing && target) {
    // An unavailable deep-link target says nothing about access to its siblings.
    const lost = results.find((row) => row.id === target && row.unavailable);
    if (lost) target = (rows.find((row) => row.seq >= lost.seq) ?? rows.at(-1))?.id;
  }
  const { items, previous, next } = await windowOf(rows, { ...query, target }, key, me.id);
  const ids = [first?.id, ...items.map((row) => row.id)];
  const entries = await tx.list(
    "entry",
    "id IN (SELECT value FROM json_each(?)) AND NOT coalesce(json_extract(data,'$.trashed'),0)",
    JSON.stringify(ids),
  );
  const map = new Map(entries.map((row) => [row.id, row]));
  const opening = map.get(first?.id) ?? placeholder(post, 1);
  const replies = items.map((row) => ({
    ...(map.get(row.id) ?? placeholder(post, row.seq, row.id)),
    group: row.group,
  }));
  const reactions = await tx.list(
    "reaction",
    "json_extract(data,'$.entry') IN (SELECT value FROM json_each(?))",
    JSON.stringify([...map.keys()]),
  );
  const { targets, bylines, linkVersions } = await identify(tx, me, post.id, entries, [
    me.id,
    ...reactions.map((row) => row.member),
  ]);
  for (const row of [opening, ...replies]) {
    if (row.lead) row.summary = sentence(row.lead, bylines, targets);
  }
  const count = results.filter((row) => row.seq > 1 && !row.unavailable).length;
  const references = entries.flatMap((row) =>
    row.blocks.filter(isReference).map((b) => b.data.target),
  );
  const links = await resolveItems(tx, me, references);
  // A preview can be the only visible use of a File on this page.
  for (const id of references) linkVersions[id] = links[id]?.version ?? 0;
  if (!opening.summary) {
    const link = opening.blocks.find(isReference);
    if (link) opening.summary = links[link.data.target]?.name ?? "此内容不可用";
  }
  const shared = opening.author === me.id && (await collaborative(tx, post, opening));
  return {
    post,
    opening,
    withoutImages,
    matched: rows.length,
    assets: await assets(tx, entries),
    links,
    linkVersions,
    shared,
    replies,
    through: tx.revision,
    reactions,
    bylines,
    targets,
    count,
    previous,
    next,
  };
}
