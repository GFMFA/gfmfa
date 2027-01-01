import type { Env } from "../cloudflare.config.ts";
import { elements } from "./content.ts";
import {
  batchMap,
  type DriveItemRow,
  MEMBER_COLS,
  type MemberRow,
  readConsistent,
  requireThat,
  tagRead,
  toDriveItem,
  toMember,
} from "./database.ts";
import { type Asset, HANDLE_COLS, type HandleRow, toHandle } from "./handles.ts";
import {
  ENTRY_COLS,
  type EntryRow,
  parsePostBase,
  postBaseStmts,
  type Query,
  readPage,
  toEntry,
} from "./page.ts";
import { attachment as isAttachment, reference as isReference } from "./projections.ts";
import type { DriveItem, Entry, Handle, Post } from "./records.ts";
import { readAccess, spaceListStmts } from "./scope.ts";
import { digest } from "./secrets.ts";
import {
  attribution,
  bylinesOf,
  labelReferences,
  parseEntryMeta,
  staticSummary,
} from "./view-index.ts";

export interface PostRow {
  id: string;
  space_id: string;
  created_at: number;
  published_at: number;
  activity_at: number;
  last_seq: number;
  locked: number;
  pinned_at: number | null;
  trashed: number;
  quiet_through: number;
  reactions_through: number;
  updated_at: number;
}

export const POST_COLS = `id, space_id, created_at, published_at, activity_at, last_seq, locked,
  pinned_at, trashed, quiet_through, reactions_through, updated_at`;

export function toPost(row: PostRow): Post {
  return {
    id: row.id,
    space: row.space_id,
    created: row.created_at,
    published: row.published_at,
    activity: row.activity_at,
    last: row.last_seq,
    locked: Boolean(row.locked) || undefined,
    pinned: row.pinned_at ?? undefined,
    trashed: Boolean(row.trashed) || undefined,
    quietThrough: row.quiet_through || undefined,
    reactionsThrough: row.reactions_through || undefined,
    updatedAt: row.updated_at,
  };
}

function pickFirstPhoto(
  entryId: string | null,
  rawMeta: string | null,
  handlesById: Map<string, Handle>,
): Asset | undefined {
  if (!entryId || !rawMeta) return undefined;
  for (const id of parseEntryMeta(rawMeta, false).attachments) {
    const h = handlesById.get(id);
    if (h?.kind === "attachment" && h.owner === entryId && h.mime.startsWith("image/")) {
      return { id: h.id, name: h.name, mime: h.mime, bytes: h.bytes };
    }
  }
  return undefined;
}

export async function posts(
  env: Env,
  token: string,
  { space, order = "activity" }: { space: string; order?: "activity" | "created" },
) {
  return readConsistent(env, async (r) => {
    const wave = await r.batch([
      r.actor(token),
      ...spaceListStmts(r, token),
      r.sql(
        `SELECT p.id, p.created_at AS created, p.locked, p.pinned_at AS pinned,
         p.published_at AS published,
         coalesce(e.title, '') AS title,
         coalesce(${staticSummary}, '此内容不可用') AS summary,
         e.id AS entry, e.meta,
         ${attribution}
         FROM posts p
         LEFT JOIN entries e ON e.post_id = p.id AND e.seq = 1 AND e.trashed = 0
         LEFT JOIN members m ON m.id = e.author_id
         WHERE p.space_id = ? AND p.trashed = 0`,
        space,
      ),
      r.sql(
        `SELECT post_id AS post, count(*) AS n, max(published_at) AS activity, max(created_at) AS latest
         FROM entries WHERE space_id = ? AND trashed = 0 AND seq > 1
         GROUP BY post_id`,
        space,
      ),
      r.sql(
        `SELECT ${HANDLE_COLS.split(", ")
          .map((c) => `h.${c}`)
          .join(", ")}
         FROM entries e
         JOIN handles h ON h.owner_id = e.id AND h.kind = 'attachment'
         WHERE e.space_id = ? AND e.seq = 1 AND e.trashed = 0`,
        space,
      ),
    ]);
    const { visibleSpaces } = readAccess(r, wave[0], [wave[1], wave[2], wave[3], wave[4]], space);
    const rawPosts = wave[5].results as {
      id: string;
      created: number;
      locked: number;
      pinned: number | null;
      published: number;
      title: string;
      summary: string;
      entry: string | null;
      meta: string | null;
      author: string | null;
      authorActive: number | null;
      authorAvatar: string | null;
    }[];
    const replyMap = new Map(
      (wave[6].results as { post: string; n: number; activity: number; latest: number }[]).map(
        (row) => [row.post, row],
      ),
    );
    const handlesById = new Map((wave[7].results as HandleRow[]).map((h) => [h.id, toHandle(h)]));

    await labelReferences(r, visibleSpaces, rawPosts, true);
    const sortKey = (row: (typeof rawPosts)[number]) =>
      order === "activity" ? (replyMap.get(row.id)?.activity ?? row.published) : row.published;
    const list = rawPosts
      .sort((a, b) => (a.pinned ?? Infinity) - (b.pinned ?? Infinity) || sortKey(b) - sortKey(a))
      .map(({ entry, meta, published: _, ...row }) => {
        const rep = replyMap.get(row.id);
        return {
          ...row,
          locked: row.locked ? 1 : null,
          replies: rep?.n ?? 0,
          lastReply: rep?.latest ?? null,
          photo: pickFirstPhoto(entry, meta, handlesById),
        };
      });
    return tagRead(list, r.revision, r.token);
  });
}

export async function readPost(env: Env, token: string, query: Query) {
  return readConsistent(env, async (r) => {
    const narrowView =
      query.view === "gallery" || (query.view === "table" && !!(query.filter ?? "").trim())
        ? query.view
        : undefined;
    const defaultOldest =
      (!query.view || query.view === "discussion") &&
      (!query.order || query.order === "oldest") &&
      !query.cursor &&
      !query.target;
    const wave1 = await r.batch([
      r.actor(token),
      r.sql(`SELECT ${POST_COLS} FROM posts WHERE id = ?`, query.id),
      ...spaceListStmts(r, token),
      ...postBaseStmts(r, query.id, { narrowView, defaultOldest }),
    ]);
    const postRow = wave1[1].results[0] as PostRow | undefined;
    const post = postRow ? toPost(postRow) : undefined;
    requireThat(post && !post.trashed);
    const { me, visibleSpaces } = readAccess(
      r,
      wave1[0],
      [wave1[2], wave1[3], wave1[4], wave1[5]],
      post.space,
    );
    const preload = parsePostBase(wave1, 6, post.last, !!narrowView);
    return tagRead(await readPage(r, me, post, visibleSpaces, query, preload), r.revision, r.token);
  });
}

export async function citations(
  env: Env,
  token: string,
  { id, before }: { id: string; before?: number },
) {
  return readConsistent(env, async (r) => {
    const wave = await r.batch([
      r.actor(token),
      r.sql(`SELECT ${POST_COLS} FROM posts WHERE id = ?`, id),
      ...spaceListStmts(r, token),
      r.sql(
        `SELECT e.id, e.seq, ${staticSummary} AS summary
         FROM entries e WHERE e.post_id = ? AND e.trashed = 0 ORDER BY e.seq`,
        id,
      ),
    ]);
    const postRow = wave[1].results[0] as PostRow | undefined;
    const post = postRow ? toPost(postRow) : undefined;
    requireThat(post && !post.trashed);
    const { visibleSpaces } = readAccess(
      r,
      wave[0],
      [wave[2], wave[3], wave[4], wave[5]],
      post.space,
    );
    const limit = before ?? post.last + 1;
    const results = (wave[6].results as Pick<Entry, "id" | "seq" | "summary">[]).filter(
      (row) => row.seq < limit,
    );
    await labelReferences(r, visibleSpaces, results, true);
    return results;
  });
}

export async function history(env: Env, token: string, { id }: { id: string }) {
  return readConsistent(env, async (r) => {
    const wave1 = await r.batch([
      r.actor(token),
      r.sql(`SELECT ${ENTRY_COLS} FROM entries WHERE id = ?`, id),
      ...spaceListStmts(r, token),
      r.sql(
        `SELECT id, post_id, space_id, seq, author_id, reply_to_id, title, blocks,
         summary, lead, meta, created_at, published_at, edited_at, version, 0 AS trashed, 0 AS quiet_through
         FROM entry_editions WHERE entry_id = ? ORDER BY version`,
        id,
      ),
    ]);
    const entryRow = wave1[1].results[0] as EntryRow | undefined;
    const entry = entryRow ? toEntry(entryRow) : undefined;
    requireThat(entry && !entry.trashed);
    const { visibleSpaces } = readAccess(
      r,
      wave1[0],
      [wave1[2], wave1[3], wave1[4], wave1[5]],
      entry.space,
    );
    const versions = [...(wave1[6].results as EntryRow[]).map(toEntry), entry];
    const handleIds = versions.flatMap((v) =>
      v.blocks.filter(isAttachment).map((b) => b.data.handle),
    );
    const linkIds = versions.flatMap((v) => v.blocks.filter(isReference).map((b) => b.data.target));
    const targetIds = versions.flatMap((v) => [
      ...(v.replyTo ? [v.replyTo] : []),
      ...elements(v.blocks).flatMap((i) => (i.kind === "citation" ? [i.entry] : [])),
    ]);
    const memberIds = versions.flatMap((v) => [
      v.author,
      ...elements(v.blocks).flatMap((i) => (i.kind === "mention" ? [i.member] : [])),
    ]);
    const wave2 = await batchMap(
      r,
      {
        post: r.sql("SELECT id, trashed FROM posts WHERE id = ?", entry.post),
        handles: handleIds.length
          ? r.sql(
              `SELECT ${HANDLE_COLS} FROM handles WHERE id IN (SELECT value FROM json_each(?))`,
              JSON.stringify([...new Set(handleIds)]),
            )
          : undefined,
        links: linkIds.length ? r.itemsIn(linkIds, visibleSpaces) : undefined,
        targets: targetIds.length
          ? r.sql(
              `SELECT e.id, e.author_id AS author, e.seq, ${staticSummary} AS summary
               FROM entries e WHERE e.post_id = ? AND e.trashed = 0
               AND e.id IN (SELECT value FROM json_each(?))`,
              entry.post,
              JSON.stringify([...new Set(targetIds)]),
            )
          : undefined,
        members: memberIds.length
          ? r.sql(
              `SELECT ${MEMBER_COLS} FROM members WHERE id IN (SELECT value FROM json_each(?))`,
              JSON.stringify([...new Set(memberIds)]),
            )
          : undefined,
      },
      !targetIds.length,
    );
    const parent = wave2.post?.results[0] as { id: string; trashed: number } | undefined;
    requireThat(parent && !parent.trashed);
    const assets: Record<string, Asset> = Object.fromEntries(
      ((wave2.handles?.results ?? []) as HandleRow[])
        .map(toHandle)
        .filter((h) => h.kind === "attachment" && h.owner === entry.id)
        .map(({ id: hid, name, bytes, mime }) => [hid, { id: hid, name, bytes, mime }]),
    );
    const links: Record<string, DriveItem> = Object.fromEntries(
      ((wave2.links?.results ?? []) as DriveItemRow[]).map((row) => {
        const i = toDriveItem(row);
        return [i.id, i];
      }),
    );
    const targetRows = (wave2.targets?.results ?? []) as Pick<
      Entry,
      "author" | "id" | "seq" | "summary"
    >[];
    const members = ((wave2.members?.results ?? []) as MemberRow[]).map(toMember);
    const extraAuthors = targetRows
      .map((t) => t.author)
      .filter((a) => !members.some((m) => m.id === a));
    const needsLabels = targetRows.some((t) => !t.summary);
    if (extraAuthors.length) {
      const [extraRes] = await r.batch(
        [
          r.sql(
            `SELECT ${MEMBER_COLS} FROM members WHERE id IN (SELECT value FROM json_each(?))`,
            JSON.stringify([...new Set(extraAuthors)]),
          ),
        ],
        { verify: !needsLabels },
      );
      members.push(...(extraRes.results as MemberRow[]).map(toMember));
    }
    await labelReferences(r, visibleSpaces, targetRows, true);
    const targets = Object.fromEntries(targetRows.map((row) => [row.id, row]));
    return { versions, assets, links, targets, bylines: bylinesOf(members) };
  });
}

const maxProfileEdits = 100;

export async function changes(
  env: Env,
  token: string,
  query: Query & {
    after: number;
    through: number;
    versions: Record<string, number>;
    profiles?: string;
  },
) {
  const { id, after, through } = query;
  const versionIds = Object.keys(query.versions);
  return readConsistent(env, async (r) => {
    const stmts: D1PreparedStatement[] = [
      r.actor(token),
      r.sql(`SELECT ${POST_COLS} FROM posts WHERE id = ?`, id),
      ...spaceListStmts(r, token),
      r.sql(
        `SELECT id, min(seq) AS seq, count(*) AS count FROM entries
         WHERE post_id = ? AND seq > ? AND trashed = 0`,
        id,
        after,
      ),
      r.sql(
        `SELECT 1 FROM entries WHERE post_id = ? AND updated_at > ? AND seq <= ?
         UNION ALL SELECT 1 FROM entry_anchors WHERE post_id = ? AND created_at > ? AND seq <= ? LIMIT 1`,
        id,
        through,
        after,
        id,
        through,
        after,
      ),
      r.sql(
        `SELECT m.id, m.updated_at, ${attribution}
         FROM members m WHERE m.updated_at > ? ORDER BY m.updated_at LIMIT ?`,
        through,
        maxProfileEdits + 1,
      ),
    ];
    if (versionIds.length) {
      stmts.push(
        r.sql(
          "SELECT id, space_id, version FROM drive_items WHERE removed_root_id IS NULL AND id IN (SELECT value FROM json_each(?))",
          JSON.stringify(versionIds),
        ),
      );
    }
    const wave1 = await r.batch(stmts);
    const postRow = wave1[1].results[0] as PostRow | undefined;
    const post = postRow ? toPost(postRow) : undefined;
    requireThat(post && !post.trashed);
    const { me, visibleSpaces } = readAccess(
      r,
      wave1[0],
      [wave1[2], wave1[3], wave1[4], wave1[5]],
      post.space,
    );
    const visibleSet = new Set(visibleSpaces);
    const next = wave1[6].results[0] as { id: string | null; count: number } | undefined;
    const linkItems = versionIds.length
      ? (wave1[9].results as { id: string; space_id: string; version: number }[]).filter((item) =>
          visibleSet.has(item.space_id),
        )
      : [];
    const linkMap = new Map(linkItems.map((i) => [i.id, i]));
    const stale = versionIds.some(
      (key) => query.versions[key] !== (linkMap.get(key)?.version ?? 0),
    );
    // Profile edits do not advance the reader's progress. A timestamp alone can
    // miss a second Member's edit committed in the same tick or out of order.
    const edits = wave1[8].results;
    // Only reuse complete results against the same access, content and Drive versions.
    const profiles =
      edits.length && edits.length <= maxProfileEdits
        ? await digest(env.KEY, "post-profiles", id, r.token, JSON.stringify(edits))
        : undefined;
    const reading =
      wave1[7].results.length > 0 ||
      stale ||
      (post.reactionsThrough ?? 0) > through ||
      (edits.length > 0 && (!profiles || profiles !== query.profiles))
        ? await readPage(
            r,
            me,
            { ...post, last: Math.min(after, post.last) },
            visibleSpaces,
            query,
            undefined,
            true,
          )
        : undefined;
    return tagRead(
      {
        locked: !!post.locked,
        through: r.revision,
        count: next?.count ?? 0,
        first: next?.id ?? undefined,
        profiles,
        reading,
      },
      r.revision,
      r.token,
    );
  });
}

export async function myPosts(env: Env, token: string) {
  return readConsistent(env, async (r) => {
    const wave = await r.batch([
      r.actor(token),
      ...spaceListStmts(r, token),
      r.sql(
        `SELECT p.id, p.created_at AS created, p.space_id AS space,
         e.title, ${staticSummary} AS summary, e.id AS entry, e.meta
         FROM sessions s
         JOIN members m ON m.id = s.member_id
         JOIN entries e ON e.author_id = m.id AND e.seq = 1 AND e.trashed = 0
         JOIN posts p ON p.id = e.post_id AND p.trashed = 0
         WHERE s.id = ? AND s.expires_at > ? AND m.active = 1
         ORDER BY e.published_at DESC`,
        token,
        r.now,
      ),
    ]);
    const { visibleSpaces } = readAccess(r, wave[0], [wave[1], wave[2], wave[3], wave[4]]);
    const visibleSet = new Set(visibleSpaces);
    const rows = (
      wave[5].results as {
        id: string;
        created: number;
        space: string;
        title: string;
        summary: string;
        entry: string;
        meta: string | null;
      }[]
    ).filter((row) => visibleSet.has(row.space));

    const attEntryIds = rows
      .filter((row) => row.meta?.includes('"attachments"'))
      .map((row) => row.entry);
    const handlesById = new Map<string, Handle>();
    if (attEntryIds.length) {
      const needsLabels = rows.some((row) => !row.summary);
      const [hRes] = await r.batch(
        [
          r.sql(
            `SELECT ${HANDLE_COLS} FROM handles WHERE owner_id IN (SELECT value FROM json_each(?))`,
            JSON.stringify(attEntryIds),
          ),
        ],
        { verify: !needsLabels },
      );
      for (const h of (hRes.results as HandleRow[]).map(toHandle)) handlesById.set(h.id, h);
    }
    await labelReferences(r, visibleSpaces, rows, true);
    const list = rows.map(({ entry, meta, ...row }) => ({
      ...row,
      photo: pickFirstPhoto(entry, meta, handlesById),
    }));
    return tagRead(list, r.revision, r.token);
  });
}
