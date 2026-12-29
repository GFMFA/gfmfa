import type { Env } from "../cloudflare.config.ts";
import { signal } from "./activity.ts";
import { actor } from "./admission.ts";
import { type Block, body, elements, firstLine } from "./content.ts";
import { type Change, requireThat, transact } from "./database.ts";
import { resolveItems } from "./drive.ts";
import { assets, claimAttachments } from "./handles.ts";
import { checksum } from "./ledger.ts";
import { identify, page, type Query } from "./page.ts";
import { reference as isReference } from "./projections.ts";
import type { Entry, Member } from "./records.ts";
import { access, canRead, writable } from "./scope.ts";
import { opaque } from "./secrets.ts";

export interface Submission {
  space: string;
  operation: string;
  title?: string;
  post?: string;
  replyTo?: string;
  blocks: unknown[];
}

async function checkTargets(
  tx: Change,
  me: Member,
  post: string,
  seq: number,
  blocks: Block[],
  replyTo?: string,
  previous: Block[] = [],
) {
  const old = previous.filter(isReference);
  const links = blocks
    .filter(isReference)
    .filter(
      (link) =>
        !old.some(
          (b) =>
            b.id === link.id &&
            b.data.kind === link.data.kind &&
            b.data.target === link.data.target,
        ),
    );
  const available = await resolveItems(
    tx,
    me,
    links.map((item) => item.data.target),
  );
  requireThat(links.every((link) => available[link.data.target]?.kind === link.data.kind));
  const previousTargets = new Set(
    elements(previous).flatMap((item) => (item.kind === "citation" ? [item.entry] : [])),
  );
  const ids = elements(blocks).flatMap((item) =>
    item.kind === "citation" && !previousTargets.has(item.entry) ? [item.entry] : [],
  );
  if (replyTo) ids.push(replyTo);
  if (!ids.length) return;
  const targets = await tx.list(
    "entry",
    "id IN (SELECT value FROM json_each(?))",
    JSON.stringify(ids),
  );
  requireThat(
    targets.length === new Set(ids).size &&
      targets.every((row) => !row.trashed && row.post === post && row.seq < seq),
  );
}

function storeEntry(tx: Change, entry: Entry) {
  requireThat(
    new TextEncoder().encode(JSON.stringify(entry)).byteLength <= 1_000_000,
    "每条内容上限为 1 MB，请精简文字或拆分回复。",
    413,
  );
  tx.put("entry", { ...entry, lead: firstLine(entry.blocks) });
}

export async function publish(env: Env, token: string, input: Submission) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, input.space);
    const key = await checksum(JSON.stringify([me.id, input.operation]));
    const fingerprint = await checksum(
      JSON.stringify([input.post, input.replyTo, input.title?.trim() ?? "", input.blocks]),
    );
    const retry = await tx.get("submission", key);
    if (retry) {
      requireThat("space" in retry && retry.space === space.id);
      requireThat(
        retry.fingerprint === fingerprint,
        "之前的内容已发布。请复制当前草稿，再编辑已发布的内容。",
        409,
      );
      return { post: retry.post, entry: retry.entry, seq: retry.seq };
    }
    writable(space);
    const { blocks, summary } = body(input.blocks);
    const post = input.post ?? opaque();
    const current = await tx.get("post", post);
    if (input.post) requireThat(current?.space === space.id && !current.trashed && !input.title);
    requireThat(!current?.locked, "帖子已锁定，暂时不能回复。", 409);
    const seq = (current?.last ?? 0) + 1;
    await checkTargets(tx, me, post, seq, blocks, input.replyTo);
    const entry = opaque();
    tx.put("post", {
      ...current,
      id: post,
      space: space.id,
      created: current?.created ?? tx.now,
      published: current?.published ?? tx.revision + 1,
      last: seq,
      activity: tx.revision + 1,
    });
    const row = {
      id: entry,
      published: tx.revision + 1,
      version: 1,
      post,
      space: space.id,
      seq,
      author: me.id,
      created: tx.now,
      title: input.title?.trim() ?? "",
      blocks,
      summary,
      replyTo: input.replyTo,
    };
    await claimAttachments(tx, row);
    storeEntry(tx, row);
    await signal(tx, space, row);
    const result = { post, entry, seq };
    tx.put("submission", { id: key, space: space.id, fingerprint, ...result });
    return result;
  });
}

export async function posts(
  env: Env,
  token: string,
  { space, order = "activity" }: { space: string; order?: "activity" | "created" },
) {
  return transact(env, async (tx) => {
    await access(tx, await actor(tx, token), space);
    const rows = await tx
      .sql(
        `SELECT p.id,json_extract(p.data,'$.created') AS created,json_extract(p.data,'$.locked') AS locked,json_extract(p.data,'$.pinned') AS pinned,coalesce(json_extract(e.data,'$.title'),'') AS title,
      coalesce(json_extract(e.data,'$.summary'),'此内容不可用') AS summary,
      (SELECT count(*) FROM current c WHERE c.kind='entry' AND json_extract(c.data,'$.post')=p.id
        AND json_extract(c.data,'$.seq')>1 AND NOT coalesce(json_extract(c.data,'$.trashed'),0)) AS replies
      FROM current p LEFT JOIN current e ON e.kind='entry' AND NOT coalesce(json_extract(e.data,'$.trashed'),0) AND json_extract(e.data,'$.post')=p.id AND json_extract(e.data,'$.seq')=1
      WHERE p.kind='post' AND NOT coalesce(json_extract(p.data,'$.trashed'),0) AND json_extract(p.data,'$.space')=? ORDER BY pinned IS NULL,pinned,
      CASE WHEN ?='created' THEN json_extract(p.data,'$.published') ELSE json_extract(p.data,'$.activity') END DESC`,
        space,
        order,
      )
      .all<{
        id: string;
        created: number;
        locked: number | null;
        pinned: number | null;
        title: string;
        summary: string;
        replies: number;
      }>();
    return rows.results;
  });
}

export async function readPost(env: Env, token: string, query: Query) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const post = await tx.get("post", query.id);
    requireThat(post && !post.trashed);
    await access(tx, me, post.space);
    return page(tx, env.KEY, me, post, query);
  });
}

export async function citations(
  env: Env,
  token: string,
  { id, before }: { id: string; before?: number },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const post = await tx.get("post", id);
    requireThat(post && !post.trashed);
    await access(tx, me, post.space);
    const { results } = await tx
      .sql(
        `SELECT id,json_extract(data,'$.seq') AS seq,json_extract(data,'$.summary') AS summary
       FROM current WHERE kind='entry' AND json_extract(data,'$.post')=? AND json_extract(data,'$.seq')<?
       AND NOT coalesce(json_extract(data,'$.trashed'),0) ORDER BY seq`,
        id,
        before ?? post.last + 1,
      )
      .all<Pick<Entry, "id" | "seq" | "summary">>();
    return results;
  });
}

export async function revise(
  env: Env,
  token: string,
  input: { id: string; title?: string; version: number; blocks: unknown[] },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const entry = await tx.get("entry", input.id);
    requireThat(
      entry &&
        !entry.trashed &&
        me.id === entry.author &&
        (entry.seq === 1 || input.title === undefined),
    );
    const space = await access(tx, me, entry.space);
    writable(space);
    const parent = await tx.get("post", entry.post);
    requireThat(parent && !parent.trashed);
    requireThat(!parent.locked, "帖子已锁定，暂时不能编辑。", 409);
    requireThat(input.version === entry.version, "内容已更新，请先查看最新版本。", 409);
    const { blocks, summary } = body(input.blocks, entry.blocks);
    await checkTargets(tx, me, entry.post, entry.seq, blocks, undefined, entry.blocks);
    tx.put("edition", { ...entry, id: opaque(), source: entry.id });
    const next = {
      ...entry,
      blocks,
      summary,
      title: input.title?.trim() ?? entry.title,
      edited: tx.now,
      version: entry.version + 1,
    };
    await claimAttachments(tx, next);
    storeEntry(tx, next);
    await signal(tx, space, next, entry);
  });
}

export async function history(env: Env, token: string, { id }: { id: string }) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const entry = await tx.get("entry", id);
    requireThat(entry && !entry.trashed);
    await access(tx, me, entry.space);
    const parent = await tx.get("post", entry.post);
    requireThat(parent && !parent.trashed);
    const previous = await tx.list("edition", "json_extract(data,'$.source')=? ORDER BY since", id);
    const versions = [...previous, entry];
    const files = await assets(
      tx,
      versions.map((v) => ({ ...v, id: entry.id })),
    );
    const links = await resolveItems(
      tx,
      me,
      versions.flatMap((v) => v.blocks.filter(isReference).map((link) => link.data.target)),
    );
    return { versions, assets: files, links, ...(await identify(tx, entry.post, versions)) };
  });
}

export async function react(
  env: Env,
  token: string,
  { id, symbol, active }: { id: string; symbol: string; active: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const entry = await tx.get("entry", id);
    requireThat(entry && !entry.trashed && ["👍", "👀", "❤", "🎉", "🤔"].includes(symbol));
    writable(await access(tx, me, entry.space));
    const parent = await tx.get("post", entry.post);
    requireThat(parent && !parent.trashed);
    requireThat(!parent.locked, "帖子已锁定，暂时不能回应。", 409);
    const key = [id, me.id, symbol].join(":");
    const current = await tx.get("reaction", key);
    if (!!current === active) return;
    tx.put("post", { ...parent, reactionsThrough: tx.revision + 1 });
    if (!active) tx.remove("reaction", key);
    else
      tx.put("reaction", {
        id: key,
        entry: id,
        member: me.id,
        post: entry.post,
        space: entry.space,
        symbol,
      });
  });
}

export async function lock(
  env: Env,
  token: string,
  { id, locked, reason }: { id: string; locked: boolean; reason?: string },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const post = await tx.get("post", id);
    requireThat(post && !post.trashed);
    writable(await access(tx, me, post.space, true));
    if (!!post.locked === locked) return;
    const kind = locked ? "lock" : "unlock";
    tx.put("post", { ...post, locked });
    tx.audit(me.id, kind, id, post.space);
    const [first] = await tx.list(
      "entry",
      "json_extract(data,'$.post')=? AND json_extract(data,'$.seq')=1",
      id,
    );
    if (first?.author && first.author !== me.id)
      tx.put("notice", {
        id: opaque(),
        recipient: first.author,
        kind,
        target: id,
        space: post.space,
        revision: tx.revision + 1,
        at: tx.now,
        reason: reason?.trim(),
      });
  });
}

export async function pin(
  env: Env,
  token: string,
  { id, pinned }: { id: string; pinned: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const post = await tx.get("post", id);
    requireThat(post && !post.trashed);
    writable(await access(tx, me, post.space, true));
    if (!!post.pinned === pinned) return;
    if (pinned) {
      const current = await tx.list(
        "post",
        "json_extract(data,'$.space')=? AND json_extract(data,'$.pinned') IS NOT NULL",
        post.space,
      );
      requireThat(current.length < 3, "已置顶 3 篇帖子，请先取消置顶其中一篇。", 409);
    }
    tx.put("post", { ...post, pinned: pinned ? tx.revision + 1 : undefined });
    tx.audit(me.id, pinned ? "pin" : "unpin", id, post.space);
  });
}

export async function changes(
  env: Env,
  token: string,
  query: Query & { after: number; through: number; versions: Record<string, number> },
) {
  const { id, after, through } = query;
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const post = await tx.get("post", id);
    requireThat(post && !post.trashed);
    await access(tx, me, post.space);
    const next = await tx
      .sql(
        `SELECT id,min(json_extract(data,'$.seq')) AS seq,count(*) AS count FROM current
    WHERE kind='entry' AND json_extract(data,'$.post')=? AND json_extract(data,'$.seq')>?
     AND NOT coalesce(json_extract(data,'$.trashed'),0)`,
        id,
        after,
      )
      .first<{ id: string | null; count: number }>();
    const changed = await tx
      .sql(
        `SELECT 1 FROM current WHERE since>? AND kind IN ('entry','anchor')
     AND json_extract(data,'$.post')=? AND json_extract(data,'$.seq')<=?
        UNION ALL SELECT 1 FROM current WHERE kind='member' AND since>? LIMIT 1`,
        through,
        id,
        after,
        through,
      )
      .first();
    const ids = Object.keys(query.versions);
    const links = await resolveItems(tx, me, ids);
    const stale = ids.some((key) => query.versions[key] !== (links[key]?.version ?? 0));
    const reading =
      changed || stale || (post.reactionsThrough ?? 0) > through
        ? await page(tx, env.KEY, me, { ...post, last: Math.min(after, post.last) }, query, true)
        : undefined;
    return {
      locked: !!post.locked,
      count: next?.count ?? 0,
      first: next?.id ?? undefined,
      reading,
    };
  });
}

export async function myPosts(env: Env, token: string) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const visible = (await tx.list("space")).filter((s) => canRead(s, me)).map((s) => s.id);
    const { results } = await tx
      .sql(
        `SELECT p.id,json_extract(p.data,'$.created') AS created,
    json_extract(p.data,'$.space') AS space,json_extract(e.data,'$.title') AS title,
    json_extract(e.data,'$.summary') AS summary FROM current e JOIN current p
     ON p.kind='post' AND p.id=json_extract(e.data,'$.post')
    WHERE e.kind='entry' AND json_extract(e.data,'$.author')=? AND json_extract(e.data,'$.seq')=1
     AND NOT coalesce(json_extract(e.data,'$.trashed'),0) AND NOT coalesce(json_extract(p.data,'$.trashed'),0)
     AND json_extract(e.data,'$.space') IN (SELECT value FROM json_each(?))
    ORDER BY json_extract(e.data,'$.published') DESC`,
        me.id,
        JSON.stringify(visible),
      )
      .all<{ id: string; created: number; space: string; title: string; summary: string }>();
    return results;
  });
}
