import type { Env } from "../cloudflare.config.ts";
import { elements } from "./content.ts";
import {
  actorStmt,
  type Change,
  parseRows,
  readBatch,
  readConsistent,
  requireActor,
  requireThat,
} from "./database.ts";
import type { Entry, Member, Notice, Space } from "./records.ts";
import { access, canRead, memberTx } from "./scope.ts";
import { attribution, labelReferencesBatch, staticSummary } from "./view-index.ts";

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
      ? await tx.get("entry", entry.replyTo)
      : (await tx.list("entry", "post=? AND seq_num=1", entry.post))[0];
    if (parent && !parent.trashed) targets.add(parent.author);
  }
  targets.delete(entry.author);
  if (!targets.size) return;
  const members = await tx.getMany("member", [...targets]);
  for (const member of members) {
    if (!canRead(space, member)) continue;
    tx.put("alert", {
      id: `${member.id}:${entry.id}`,
      space: space.id,
      entry: entry.id,
      post: entry.post,
      recipient: member.id,
      revision: tx.revision + 1,
      at: tx.now,
      seq: entry.seq,
    });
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

// Shared CTE for unread count and inbox details. Uses CROSS JOIN +
// entries_by_space_pub & attention_recipient indexes for zero table scans.
const INBOX_CTE = `WITH me AS (
  SELECT m.id, CAST(json_extract(m.data,'$.activation') AS INTEGER) AS act
  FROM current s JOIN current m ON m.kind='member' AND m.id=s.member_ref
  WHERE s.kind='session' AND s.id=?1 AND s.expires>?2 AND m.active=1
),
vis AS (
  SELECT sp.id,
    max(me.act, coalesce(json_extract(sp.data,'$.quietThrough'),0),
        coalesce(json_extract(sp.data,'$.joined."' || me.id || '"'),0)) AS direct_floor,
    CASE
      WHEN json_extract(sp.data,'$.commons') OR json_extract(sp.data,'$.private') THEN
        max(me.act, coalesce(json_extract(sp.data,'$.quietThrough'),0),
            coalesce(json_extract(sp.data,'$.joined."' || me.id || '"'),0))
      WHEN json_extract(sp.data,'$.follows."' || me.id || '"') IS NOT NULL THEN
        max(json_extract(sp.data,'$.follows."' || me.id || '"'),
            me.act, coalesce(json_extract(sp.data,'$.quietThrough'),0),
            coalesce(json_extract(sp.data,'$.joined."' || me.id || '"'),0))
      ELSE NULL
    END AS ambient_floor
  FROM me JOIN current sp ON sp.kind='space'
  WHERE json_extract(sp.data,'$.archived') IS NULL
    AND (NOT json_extract(sp.data,'$.private')
         OR json_extract(sp.data,'$.joined."' || me.id || '"') IS NOT NULL)
),
hits(entry_id) AS (
  SELECT e.id
  FROM vis CROSS JOIN current e
  JOIN current p ON p.kind='post' AND p.id=e.post
  CROSS JOIN me
  LEFT JOIN current r ON r.kind='read' AND r.id=me.id || ':' || p.id
  WHERE vis.ambient_floor IS NOT NULL
    AND e.kind='entry' AND e.space=vis.id AND e.published>vis.ambient_floor
    AND e.author<>me.id AND e.trashed=0 AND p.trashed=0
    AND e.published>max(coalesce(json_extract(p.data,'$.quietThrough'),0),
                        coalesce(json_extract(e.data,'$.quietThrough'),0),
                        coalesce(json_extract(r.data,'$.through'),0),
                        vis.ambient_floor)
  UNION
  SELECT a.entry_ref AS entry_id
  FROM me JOIN current a ON a.kind='alert' AND a.recipient=me.id AND a.since>me.act
  JOIN vis ON vis.id=a.space
  JOIN current e ON e.kind='entry' AND e.id=a.entry_ref
  JOIN current p ON p.kind='post' AND p.id=e.post
  LEFT JOIN current r ON r.kind='read' AND r.id=me.id || ':' || p.id
  WHERE e.author<>me.id AND e.trashed=0 AND p.trashed=0
    AND a.since>max(coalesce(json_extract(p.data,'$.quietThrough'),0),
                    coalesce(json_extract(e.data,'$.quietThrough'),0),
                    coalesce(json_extract(r.data,'$.through'),0),
                    vis.direct_floor)
)`;

export const UNREAD_COUNT_SQL = `${INBOX_CTE} SELECT count(*) AS n FROM hits`;

export function unreadCountSql(db: Env["DB"], token: string, now: number) {
  return db.prepare(UNREAD_COUNT_SQL).bind(token, now);
}

function inboxDetailsStmt(db: Env["DB"], token: string, now: number) {
  return db
    .prepare(
      `${INBOX_CTE}
      SELECT e.id AS entry, p.id AS post, e.space AS space, e.seq_num AS seq,
        e.author AS writer,
        json_extract(e.data,'$.created') AS at, e.published AS published,
        coalesce(nullif(json_extract(e.data,'$.title'),''),${staticSummary}) AS summary,
        a.since AS revision, json_extract(a.data,'$.at') AS signalled,
        CASE WHEN vis.ambient_floor IS NOT NULL AND e.published>max(coalesce(json_extract(p.data,'$.quietThrough'),0),
          coalesce(json_extract(e.data,'$.quietThrough'),0),coalesce(json_extract(r.data,'$.through'),0),vis.ambient_floor)
          THEN 1 ELSE 0 END AS ambient,
        CASE WHEN a.since>max(coalesce(json_extract(p.data,'$.quietThrough'),0),
          coalesce(json_extract(e.data,'$.quietThrough'),0),coalesce(json_extract(r.data,'$.through'),0),vis.direct_floor)
          THEN 1 ELSE 0 END AS direct,
        ${attribution}
      FROM hits
      JOIN current e ON e.kind='entry' AND e.id=hits.entry_id
      JOIN current p ON p.kind='post' AND p.id=e.post
      JOIN vis ON vis.id=e.space
      CROSS JOIN me
      LEFT JOIN current r ON r.kind='read' AND r.id=me.id || ':' || p.id
      LEFT JOIN current a ON a.kind='alert' AND a.id=me.id || ':' || e.id
      JOIN current m ON m.kind='member' AND m.id=e.author`,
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

async function loadActivitySupplement(
  r: Parameters<Parameters<typeof readConsistent>[1]>[0],
  member: Member,
  visibleIds: string[],
  current: Notice[],
  results: Item[],
) {
  const postIds = [...new Set(results.filter((row) => row.seq > 1).map((row) => row.post))];
  const needsExpired = current.some((row) => row.reason);
  const emptySummaries = results.filter((row) => !row.summary);
  const subjects: Record<string, string> = {};
  if (!needsExpired && !postIds.length && !emptySummaries.length) return subjects;

  const wave2Stmts: D1PreparedStatement[] = [];
  const expiredIdx = needsExpired ? wave2Stmts.length : -1;
  if (needsExpired) {
    wave2Stmts.push(
      r.sql(
        `WITH expired AS (
          SELECT id FROM current WHERE kind IN ('trash','recycled') AND expires<=?
        ) SELECT id FROM expired
        UNION SELECT id FROM current WHERE kind='entry' AND post IN expired
        UNION SELECT post FROM current WHERE kind='entry' AND seq_num=1 AND id IN expired
        UNION SELECT id FROM current WHERE kind='item' AND removed IN expired`,
        r.now,
      ),
    );
  }
  const headsIdx = postIds.length ? wave2Stmts.length : -1;
  if (postIds.length) {
    wave2Stmts.push(
      r.sql(
        `SELECT id AS entry, post,
         coalesce(nullif(json_extract(data,'$.title'),''),${staticSummary}) AS summary
         FROM current e WHERE kind='entry' AND seq_num=1
         AND post IN (SELECT value FROM json_each(?))
         AND trashed=0`,
        JSON.stringify(postIds),
      ),
    );
  }
  let heads: { entry: string; post: string; summary: string }[] = [];
  if (wave2Stmts.length) {
    const wave2 = await r.batch(wave2Stmts, {
      verify: !emptySummaries.length && !postIds.length,
    });
    if (expiredIdx >= 0) {
      const hidden = new Set((wave2[expiredIdx].results as { id: string }[]).map((row) => row.id));
      for (const notice of current) {
        if (notice.target && hidden.has(notice.target)) delete notice.reason;
      }
    }
    if (headsIdx >= 0) heads = wave2[headsIdx].results as typeof heads;
  }
  await labelReferencesBatch(r, member, visibleIds, [...heads, ...results], true);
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
    const [actorRes, spacesRes, noticesRes, itemsRes] = await r.batch([
      r.actor(token),
      r.listStmt("space"),
      r.sql(
        `SELECT n.data FROM current s
         JOIN current m ON m.kind='member' AND m.id=s.member_ref
         JOIN current n ON n.kind='notice' AND n.recipient=m.id AND n.since>=CAST(json_extract(m.data,'$.activation') AS INTEGER)
         WHERE s.kind='session' AND s.id=? AND s.expires>? AND m.active=1
         ORDER BY n.since DESC`,
        token,
        r.now,
      ),
      inboxDetailsStmt(r.db, token, r.now),
    ]);
    const member = requireActor(actorRes as D1Result<{ data: string }>);
    const allSpaces = parseRows<Space>(spacesRes as D1Result<{ data: string }>);
    const visible = allSpaces.filter((space) => canRead(space, member));
    const notices = parseRows<Notice>(noticesRes as D1Result<{ data: string }>);
    const current = notices.filter((row) => {
      if (!row.space) return true;
      const space = visible.find((s) => s.id === row.space);
      return space && (!space.private || row.revision >= space.joined[member.id]);
    });
    const results = itemsRes.results as Item[];
    const subjects = await loadActivitySupplement(
      r,
      member,
      visible.map((s) => s.id),
      current,
      results,
    );
    const direct = results
      .filter((item) => item.direct)
      .sort((a, b) => b.revision - a.revision)
      .map((item) => ({ ...summarizeSignal(item), at: item.signalled }));
    const ambient = results
      .filter((item) => item.ambient)
      .sort((a, b) => b.published - a.published)
      .map(summarizeSignal);
    const previews = Object.fromEntries(results.map((row) => [row.entry, row.summary]));
    return {
      direct,
      ambient,
      previews,
      subjects,
      through: r.revision,
      notices: current.map((row) => ({ ...row, text: descriptions[row.kind] })),
    };
  });
}

export async function acknowledge(
  env: Env,
  token: string,
  { post, through }: { post: string; through: number },
) {
  return memberTx(env, token, async (tx, member) => {
    const target = await tx.get("post", post);
    requireThat(
      target &&
        !target.trashed &&
        Number.isSafeInteger(through) &&
        through >= 0 &&
        through <= tx.revision,
    );
    await access(tx, member, target.space);
    const id = `${member.id}:${post}`;
    const previous = await tx.get("read", id);
    if (!previous || previous.through < through)
      tx.put("read", { id, member: member.id, post, space: target.space, through });
  });
}

export async function unreadWithRevision(env: Env, token: string) {
  const { results, revision } = await readBatch(env, (db, now) => [
    actorStmt(db, token, now),
    unreadCountSql(db, token, now),
  ]);
  requireActor(results[0] as D1Result<{ data: string }>);
  return {
    count: (results[1].results[0] as { n: number } | undefined)?.n ?? 0,
    revision,
  };
}

export async function unread(env: Env, token: string) {
  return (await unreadWithRevision(env, token)).count;
}
