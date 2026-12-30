import type { Env } from "../cloudflare.config.ts";
import { elements } from "./content.ts";
import {
  batchMap,
  type Change,
  MEMBER_COLS,
  type MemberRow,
  type ReadSession,
  readConsistent,
  requireThat,
  tagRead,
  toMember,
} from "./database.ts";
import type { Entry, Notice, Space } from "./records.ts";
import { access, canRead, memberTx, readAccess, spaceListStmts } from "./scope.ts";
import { attribution, labelReferences, staticSummary } from "./view-index.ts";

function mentions(entry: Entry) {
  return new Set(
    elements(entry.blocks).flatMap((item) => (item.kind === "mention" ? [item.member] : [])),
  );
}

export async function signal(tx: Change, space: Space, entry: Entry, previous?: Entry) {
  const targets = mentions(entry);
  if (previous) {
    for (const id of mentions(previous)) targets.delete(id);
  } else if (entry.seq > 1) {
    const parent = entry.replyTo
      ? await tx
          .sql("SELECT author_id, trashed FROM entries WHERE id = ?", entry.replyTo)
          .first<{ author_id: string; trashed: number }>()
      : await tx
          .sql("SELECT author_id, trashed FROM entries WHERE post_id = ? AND seq = 1", entry.post)
          .first<{ author_id: string; trashed: number }>();
    if (parent && !parent.trashed) targets.add(parent.author_id);
  }
  targets.delete(entry.author);
  if (!targets.size) return;
  const { results } = await tx
    .sql(
      `SELECT ${MEMBER_COLS} FROM members WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...targets]),
    )
    .all<MemberRow>();
  for (const raw of results) {
    const member = toMember(raw);
    if (!canRead(space, member)) continue;
    tx.writes.push(
      tx.sql(
        `INSERT OR REPLACE INTO alerts(recipient_id, entry_id, post_id, space_id, seq, mark, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        member.id,
        entry.id,
        entry.post,
        space.id,
        entry.seq,
        tx.mark,
        tx.now,
      ),
    );
  }
}

const descriptions = {
  trash: "空间负责人已将你的内容移入回收站。",
  purge: "空间负责人已永久删除你的内容。",
  lock: "你的帖子已锁定。",
  unlock: "你的帖子已解锁。",
  succeed: "你已自动接任空间负责人。",
  admit: "你已加入私密空间。",
  "correct-name": "组织管理员修改了你的真实姓名，前往个人资料查看。",
};

const INBOX_CTE = `WITH me AS (
  SELECT m.id, m.activation_at AS act
  FROM sessions s
  JOIN members m ON m.id = s.member_id
  WHERE s.id = ?1 AND s.expires_at > ?2 AND m.active = 1
),
vis AS (
  SELECT sp.id,
    max(me.act, sp.quiet_through, coalesce(sm.joined_at, 0)) AS direct_floor,
    CASE
      WHEN sp.is_commons = 1 OR sp.is_private = 1 THEN
        max(me.act, sp.quiet_through, coalesce(sm.joined_at, 0))
      WHEN sf.followed_at IS NOT NULL THEN
        max(sf.followed_at, me.act, sp.quiet_through, coalesce(sm.joined_at, 0))
      ELSE NULL
    END AS ambient_floor
  FROM me
  JOIN spaces sp ON sp.archived_at IS NULL
  LEFT JOIN space_members sm ON sm.space_id = sp.id AND sm.member_id = me.id
  LEFT JOIN space_follows sf ON sf.space_id = sp.id AND sf.member_id = me.id
  WHERE sp.is_private = 0 OR sm.member_id IS NOT NULL
),
hits(entry_id) AS (
  SELECT e.id
  FROM vis
  CROSS JOIN posts p
  CROSS JOIN me
  LEFT JOIN read_states r ON r.member_id = me.id AND r.post_id = p.id
  JOIN entries e ON e.post_id = p.id AND e.trashed = 0
    AND e.published_at > max(p.quiet_through, coalesce(r.through_at, 0), vis.ambient_floor)
  WHERE vis.ambient_floor IS NOT NULL
    AND p.space_id = vis.id AND p.trashed = 0 AND p.activity_at > vis.ambient_floor
    AND p.activity_at > max(p.quiet_through, coalesce(r.through_at, 0), vis.ambient_floor)
    AND e.author_id <> me.id AND e.published_at > e.quiet_through
  UNION
  SELECT a.entry_id AS entry_id
  FROM me
  JOIN alerts a ON a.recipient_id = me.id AND a.mark > me.act
  JOIN vis ON vis.id = a.space_id
  JOIN entries e ON e.id = a.entry_id
  JOIN posts p ON p.id = e.post_id
  LEFT JOIN read_states r ON r.member_id = me.id AND r.post_id = p.id
  WHERE e.author_id <> me.id AND e.trashed = 0 AND p.trashed = 0
    AND a.mark > max(p.quiet_through, e.quiet_through, coalesce(r.through_at, 0), vis.direct_floor)
)`;

export const UNREAD_COUNT_SQL = `${INBOX_CTE} SELECT count(*) AS n FROM hits`;

export function unreadCountSql(db: Env["DB"], token: string, now: number) {
  return db.prepare(UNREAD_COUNT_SQL).bind(token, now);
}

function inboxDetailsStmt(db: Env["DB"], token: string, now: number) {
  return db
    .prepare(
      `${INBOX_CTE}
      SELECT e.id AS entry, p.id AS post, e.space_id AS space, e.seq AS seq,
        e.author_id AS writer,
        e.created_at AS at, e.published_at AS published,
        coalesce(nullif(e.title, ''), ${staticSummary}) AS summary,
        a.mark AS revision, a.created_at AS signalled,
        CASE WHEN vis.ambient_floor IS NOT NULL AND e.published_at > max(p.quiet_through,
          e.quiet_through, coalesce(r.through_at, 0), vis.ambient_floor)
          THEN 1 ELSE 0 END AS ambient,
        CASE WHEN a.mark > max(p.quiet_through,
          e.quiet_through, coalesce(r.through_at, 0), vis.direct_floor)
          THEN 1 ELSE 0 END AS direct,
        ${attribution}
      FROM hits
      CROSS JOIN entries e ON e.id = hits.entry_id
      JOIN posts p ON p.id = e.post_id
      JOIN vis ON vis.id = e.space_id
      CROSS JOIN me
      LEFT JOIN read_states r ON r.member_id = me.id AND r.post_id = p.id
      LEFT JOIN alerts a ON a.recipient_id = me.id AND a.entry_id = e.id
      JOIN members m ON m.id = e.author_id`,
    )
    .bind(token, now);
}

type Signal = {
  author: string;
  authorActive: number;
  authorAvatar?: string;
  entry: string;
  post: string;
  seq: number;
  at: number;
  space: string;
};
type Item = Omit<Signal, "authorAvatar"> & {
  authorAvatar: string | null;
  summary: string;
  signalled: number;
  published: number;
  direct: number;
  ambient: number;
  revision: number;
};

interface NoticeRow {
  id: string;
  recipient_id: string;
  kind: Notice["kind"];
  space_id: string | null;
  target_id: string | null;
  reason: string | null;
  mark: number;
  created_at: number;
}

function toNotice(row: NoticeRow): Notice {
  return {
    id: row.id,
    recipient: row.recipient_id,
    kind: row.kind,
    space: row.space_id ?? undefined,
    target: row.target_id ?? undefined,
    reason: row.reason ?? undefined,
    revision: row.mark,
    at: row.created_at,
  };
}

async function loadActivitySupplement(
  r: ReadSession,
  visibleIds: string[],
  current: Notice[],
  results: Item[],
) {
  const postIds = [...new Set(results.filter((row) => row.seq > 1).map((row) => row.post))];
  const needsExpired = current.some((row) => row.reason);
  const emptySummaries = results.some((row) => !row.summary);
  const subjects: Record<string, string> = {};
  if (!needsExpired && !postIds.length && !emptySummaries) return subjects;

  const wave2 = await batchMap(
    r,
    {
      expired: needsExpired
        ? r.sql(
            `WITH expired_posts AS (
               SELECT id FROM trash_posts WHERE expires_at <= ?1
             ),
             expired_items AS (
               SELECT id FROM trash_items WHERE expires_at <= ?1
             )
             SELECT id FROM expired_posts
             UNION SELECT id FROM expired_items
             UNION SELECT id FROM entries WHERE post_id IN (SELECT id FROM expired_posts)
             UNION SELECT post_id AS id FROM entries WHERE seq = 1 AND id IN (SELECT id FROM expired_posts)
             UNION SELECT id FROM drive_items WHERE removed_root_id IN (SELECT id FROM expired_items)`,
            r.now,
          )
        : undefined,
      heads: postIds.length
        ? r.sql(
            `SELECT e.id AS entry, e.post_id AS post,
             coalesce(nullif(e.title, ''), ${staticSummary}) AS summary
             FROM entries e
             WHERE e.seq = 1 AND e.post_id IN (SELECT value FROM json_each(?)) AND e.trashed = 0`,
            JSON.stringify(postIds),
          )
        : undefined,
    },
    !emptySummaries && !postIds.length,
  );
  if (wave2.expired) {
    const hidden = new Set((wave2.expired.results as { id: string }[]).map((row) => row.id));
    for (const notice of current) {
      if (notice.target && hidden.has(notice.target)) delete notice.reason;
    }
  }
  const heads = (wave2.heads?.results ?? []) as { entry: string; post: string; summary: string }[];
  await labelReferences(r, visibleIds, [...heads, ...results], true);
  for (const row of heads) subjects[row.post] = row.summary;
  return subjects;
}

function summarizeSignal({
  author,
  authorActive,
  authorAvatar,
  entry,
  post,
  seq,
  at,
  space,
}: Item): Signal {
  return {
    author,
    authorActive,
    ...(authorAvatar ? { authorAvatar } : {}),
    entry,
    post,
    seq,
    at,
    space,
  };
}

export async function activity(env: Env, token: string) {
  return readConsistent(env, async (r) => {
    const wave1 = await r.batch([
      r.actor(token),
      ...spaceListStmts(r, token),
      r.sql(
        `SELECT n.id, n.recipient_id, n.kind, n.space_id, n.target_id, n.reason, n.mark, n.created_at
         FROM sessions s
         JOIN members m ON m.id = s.member_id
         JOIN notices n ON n.recipient_id = m.id AND n.mark >= m.activation_at
         WHERE s.id = ? AND s.expires_at > ? AND m.active = 1
         ORDER BY n.mark DESC`,
        token,
        r.now,
      ),
      inboxDetailsStmt(r.db, token, r.now),
    ]);
    const {
      me: member,
      visible,
      visibleSpaces,
    } = readAccess(r, wave1[0], [wave1[1], wave1[2], wave1[3], wave1[4]]);
    const notices = (wave1[5].results as NoticeRow[]).map(toNotice);
    const current = notices.filter((row) => {
      if (!row.space) return true;
      const space = visible.find((s) => s.id === row.space);
      return space && (!space.private || row.revision >= space.joined[member.id]);
    });
    const results = wave1[6].results as Item[];
    const extraMark = Math.max(
      0,
      ...current.map((n) => n.revision),
      ...results.map((item) => Math.max(item.published, item.revision ?? 0)),
    );
    if (extraMark > r.revision) r.observe(member, visible, undefined, extraMark);
    const subjects = await loadActivitySupplement(r, visibleSpaces, current, results);
    const direct = results
      .filter((item) => item.direct)
      .sort((a, b) => b.revision - a.revision)
      .map((item) => ({ ...summarizeSignal(item), at: item.signalled }));
    const ambient = results
      .filter((item) => item.ambient)
      .sort((a, b) => b.published - a.published)
      .map(summarizeSignal);
    const previews = Object.fromEntries(results.map((row) => [row.entry, row.summary]));
    return tagRead(
      {
        direct,
        ambient,
        previews,
        subjects,
        through: r.revision,
        notices: current.map((row) => ({ ...row, text: descriptions[row.kind] })),
      },
      r.revision,
      r.token,
    );
  });
}

export async function acknowledge(
  env: Env,
  token: string,
  { post, through }: { post: string; through: number },
) {
  return memberTx(env, token, async (tx, member) => {
    const target = await tx
      .sql("SELECT id, space_id, trashed, updated_at FROM posts WHERE id = ?", post)
      .first<{ id: string; space_id: string; trashed: number; updated_at: number }>();
    requireThat(target && !target.trashed);
    await access(tx, member, target.space_id);
    tx.advance(target.updated_at);
    requireThat(Number.isSafeInteger(through) && through >= 0 && through <= tx.mark);
    tx.writes.push(
      tx.sql(
        `INSERT INTO read_states(member_id, post_id, space_id, through_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(member_id, post_id) DO UPDATE SET through_at = max(through_at, excluded.through_at)`,
        member.id,
        post,
        target.space_id,
        through,
      ),
      tx.sql(
        "UPDATE members SET read_updated_at = max(read_updated_at + 1, ?) WHERE id = ?",
        tx.mark,
        member.id,
      ),
    );
  });
}

export async function unreadWithRevision(env: Env, token: string) {
  return readConsistent(env, async (r) => {
    const res = await r.batch([
      r.actor(token),
      ...spaceListStmts(r, token),
      unreadCountSql(r.db, token, r.now),
    ]);
    readAccess(r, res[0], [res[1], res[2], res[3], res[4]]);
    return tagRead(
      {
        count: (res[5].results[0] as { n: number } | undefined)?.n ?? 0,
        revision: r.revision,
      },
      r.revision,
      r.token,
    );
  });
}

export async function unread(env: Env, token: string) {
  return (await unreadWithRevision(env, token)).count;
}
