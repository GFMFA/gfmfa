import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { elements } from "./content.ts";
import { type Change, requireThat, transact } from "./database.ts";
import type { Entry, Member, Space } from "./records.ts";
import { access, canRead } from "./scope.ts";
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
      ? await tx.get("entry", entry.replyTo)
      : (
          await tx.list(
            "entry",
            "json_extract(data,'$.post')=? AND json_extract(data,'$.seq')=1",
            entry.post,
          )
        )[0];
    if (parent && !parent.trashed) targets.add(parent.author);
  }
  targets.delete(entry.author);
  if (!targets.size) return;
  const members = await tx.list(
    "member",
    "id IN (SELECT value FROM json_each(?))",
    JSON.stringify([...targets]),
  );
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

function inbox(tx: Change, member: Member, visible: Space[], mode: "details" | "count") {
  const spaces = visible
    .filter((space) => !space.archived)
    .map((room) => {
      const start = Math.max(
        member.activation,
        room.quietThrough ?? 0,
        room.joined[member.id] ?? 0,
      );
      const follow = room.follows[member.id];
      return {
        id: room.id,
        direct: start,
        ambient: room.commons || room.private ? start : follow ? Math.max(follow, start) : null,
      };
    });
  const selection =
    mode === "count"
      ? "count(*) AS n FROM items"
      : `items.*, ${attribution} FROM items JOIN current m ON m.kind='member' AND m.id=items.writer`;
  const sql = `WITH items AS (
   SELECT e.id AS entry,p.id AS post,json_extract(e.data,'$.space') AS space,json_extract(e.data,'$.seq') AS seq,
     json_extract(e.data,'$.author') AS writer,
     json_extract(e.data,'$.created') AS at,json_extract(e.data,'$.published') AS published,
     coalesce(nullif(json_extract(e.data,'$.title'),''),${staticSummary}) AS summary,
     a.since AS revision,json_extract(a.data,'$.at') AS signalled,
     json_extract(e.data,'$.published')>max(coalesce(json_extract(p.data,'$.quietThrough'),0),
        coalesce(json_extract(e.data,'$.quietThrough'),0),coalesce(json_extract(r.data,'$.through'),0),json_extract(s.value,'$.ambient')) AS ambient,
     a.since>max(coalesce(json_extract(p.data,'$.quietThrough'),0),coalesce(json_extract(e.data,'$.quietThrough'),0),
        coalesce(json_extract(r.data,'$.through'),0),json_extract(s.value,'$.direct')) AS direct
   FROM json_each(?1) s
   JOIN current e ON e.kind='entry' AND json_extract(e.data,'$.space')=json_extract(s.value,'$.id')
   JOIN current p ON p.kind='post' AND p.id=json_extract(e.data,'$.post')
   LEFT JOIN current r ON r.kind='read' AND r.id=?2||':'||p.id
   LEFT JOIN current a ON a.kind='alert' AND a.id=?2||':'||e.id
   WHERE json_extract(e.data,'$.author')<>?2
    AND NOT coalesce(json_extract(e.data,'$.trashed'),0) AND NOT coalesce(json_extract(p.data,'$.trashed'),0)
 ) SELECT ${selection} WHERE ambient OR direct`;
  return tx.sql(sql, JSON.stringify(spaces), member.id);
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

export async function activity(env: Env, token: string) {
  return transact(env, async (tx) => {
    const member = await actor(tx, token);
    const notices = await tx.list(
      "notice",
      "json_extract(data,'$.recipient')=? AND since>=? ORDER BY since DESC",
      member.id,
      member.activation,
    );
    const visible = (await tx.list("space")).filter((space) => canRead(space, member));
    const current = notices.filter((row) => {
      if (!row.space) return true;
      const space = visible.find((s) => s.id === row.space);
      return space && (!space.private || row.revision >= space.joined[member.id]);
    });
    if (current.some((row) => row.reason)) {
      const expired = await tx
        .sql(
          `WITH expired AS (
          SELECT id FROM current WHERE kind IN ('trash','recycled') AND json_extract(data,'$.expires')<=?
        ) SELECT id FROM expired
        UNION SELECT id FROM current WHERE kind='entry' AND json_extract(data,'$.post') IN expired
        UNION SELECT json_extract(data,'$.post') FROM current
          WHERE kind='entry' AND json_extract(data,'$.seq')=1 AND id IN expired
        UNION SELECT id FROM current WHERE kind='item' AND json_extract(data,'$.removed') IN expired`,
          tx.now,
        )
        .all<{ id: string }>();
      const hidden = new Set(expired.results.map((row) => row.id));
      for (const notice of current) {
        if (notice.target && hidden.has(notice.target)) delete notice.reason;
      }
    }
    const { results } = await inbox(tx, member, visible, "details").all<Item>();
    const postIds = new Set(results.filter((row) => row.seq > 1).map((row) => row.post));
    const subjects: Record<string, string> = {};
    let heads: { entry: string; post: string; summary: string }[] = [];
    if (postIds.size) {
      const openings = await tx
        .sql(
          `SELECT id AS entry,json_extract(data,'$.post') AS post,
           coalesce(nullif(json_extract(data,'$.title'),''),${staticSummary}) AS summary
           FROM current e WHERE kind='entry' AND json_extract(data,'$.seq')=1
           AND json_extract(data,'$.post') IN (SELECT value FROM json_each(?))
           AND NOT coalesce(json_extract(data,'$.trashed'),0)`,
          JSON.stringify([...postIds]),
        )
        .all<(typeof heads)[number]>();
      heads = openings.results;
    }
    await labelReferences(tx, member, [...heads, ...results]);
    for (const row of heads) subjects[row.post] = row.summary;
    const summary = ({
      author,
      authorActive,
      authorAvatar,
      entry,
      post,
      seq,
      at,
      space,
    }: Item): Signal => ({
      author,
      authorActive,
      ...(authorAvatar ? { authorAvatar } : {}),
      entry,
      post,
      seq,
      at,
      space,
    });
    const direct = results
      .filter((item) => item.direct)
      .sort((a, b) => b.revision - a.revision)
      .map((item) => ({ ...summary(item), at: item.signalled }));
    const ambient = results
      .filter((item) => item.ambient)
      .sort((a, b) => b.published - a.published)
      .map(summary);
    const previews = Object.fromEntries(results.map((row) => [row.entry, row.summary]));
    return {
      direct,
      ambient,
      previews,
      subjects,
      through: tx.revision,
      notices: current.map((row) => ({ ...row, text: descriptions[row.kind] })),
    };
  });
}

export async function acknowledge(
  env: Env,
  token: string,
  { post, through }: { post: string; through: number },
) {
  return transact(env, async (tx) => {
    const member = await actor(tx, token);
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
export async function unread(env: Env, token: string) {
  return transact(env, async (tx) => {
    const member = await actor(tx, token);
    const visible = (await tx.list("space")).filter((space) => canRead(space, member));
    return (await inbox(tx, member, visible, "count").first<number>("n")) ?? 0;
  });
}
