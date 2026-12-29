import type { Env } from "../cloudflare.config.ts";
import { signal } from "./activity.ts";
import { type Block, body, elements, firstLine } from "./content.ts";
import {
  type Change,
  parseRow,
  parseRows,
  readConsistent,
  requireActor,
  requireThat,
  tagRevision,
} from "./database.ts";
import { resolveItems } from "./drive.ts";
import { type Asset, assets, claimAttachments } from "./handles.ts";
import { checksum } from "./ledger.ts";
import { type Query, readPage } from "./page.ts";
import { reference as isReference } from "./projections.ts";
import type { DriveItem, Entry, Handle, Member, Post, Reaction, Space } from "./records.ts";
import { access, canRead, memberTx, spaceTx, writable } from "./scope.ts";
import { opaque } from "./secrets.ts";
import {
  attribution,
  computeEntryMeta,
  identify,
  labelReferencesBatch,
  parseEntryMeta,
  type ReplyCardRow,
  replyCardsSql,
  staticSummary,
} from "./view-index.ts";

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
  const targets = await tx.getMany("entry", ids);
  requireThat(
    targets.length === new Set(ids).size &&
      targets.every((row) => !row.trashed && row.post === post && row.seq < seq),
  );
}

async function storeEntry(tx: Change, entry: Entry, plain: string) {
  const file = await claimAttachments(tx, entry);
  if (!plain) entry.summary = file ?? "";
  requireThat(
    new TextEncoder().encode(JSON.stringify(entry)).byteLength <= 1_000_000,
    "每条内容上限为 1 MB，请精简文字或拆分回复。",
    413,
  );
  tx.put("entry", {
    ...entry,
    lead: firstLine(entry.blocks),
    meta: computeEntryMeta(entry.blocks),
  });
}

export async function publish(env: Env, token: string, input: Submission) {
  return spaceTx(env, token, input.space, {}, async (tx, me, space) => {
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
    const { blocks, plain, summary } = body(input.blocks);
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
    await storeEntry(tx, row, plain);
    await signal(tx, space, row);
    const result = { post, entry, seq };
    tx.put("submission", { id: key, space: space.id, fingerprint, ...result });
    return result;
  });
}

// Follow the opening's current blocks, never handles retained for edit history.
function pickFirstPhoto(
  entryId: string | null,
  rawMeta: string | null,
  rawBlocks: string | null,
  handlesById: Map<string, Handle>,
): Asset | undefined {
  if (!entryId || (!rawMeta && !rawBlocks)) return undefined;
  const { attachments } = parseEntryMeta(rawMeta, rawBlocks, false);
  for (const id of attachments) {
    const h = handlesById.get(id);
    if (h && h.kind === "attachment" && h.owner === entryId && h.mime.startsWith("image/")) {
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
    const [actorRes, spacesRes, postsRes, repliesRes, handlesRes] = await r.batch([
      r.actor(token),
      r.listStmt("space"),
      r.sql(
        `SELECT p.id, p.created_at AS created,
         json_extract(p.data,'$.locked') AS locked, p.pinned AS pinned,
         p.published AS published,
         coalesce(e.title,'') AS title,
         coalesce(${staticSummary},'此内容不可用') AS summary,
         e.id AS entry,
         json_extract(e.data,'$.meta') AS meta,
         CASE WHEN json_extract(e.data,'$.meta') IS NULL AND instr(e.data,'"attachment"')>0
           THEN json_extract(e.data,'$.blocks') END AS attBlocks,
         ${attribution}
         FROM current p
         LEFT JOIN current e ON e.kind='entry' AND e.post=p.id AND e.seq_num=1 AND e.trashed=0
         LEFT JOIN current m ON m.kind='member' AND m.id=e.author
         WHERE p.kind='post' AND p.space=? AND p.trashed=0`,
        space,
      ),
      r.sql(
        `SELECT post, count(*) AS n, max(published) AS activity, max(created_at) AS latest
         FROM current WHERE kind='entry' AND space=? AND trashed=0 AND seq_num>1
         GROUP BY post`,
        space,
      ),
      r.sql(
        "SELECT data FROM current WHERE kind='handle' AND space=? AND sub_kind='attachment'",
        space,
      ),
    ]);
    const me = requireActor(actorRes as D1Result<{ data: string }>);
    const allSpaces = parseRows<Space>(spacesRes as D1Result<{ data: string }>);
    const currentSpace = allSpaces.find((s) => s.id === space);
    requireThat(currentSpace && canRead(currentSpace, me));
    const visibleSpaces = allSpaces.filter((s) => canRead(s, me)).map((s) => s.id);

    const rawPosts = postsRes.results as {
      id: string;
      created: number;
      locked: number | null;
      pinned: number | null;
      published: number;
      title: string;
      summary: string;
      entry: string | null;
      meta: string | null;
      attBlocks: string | null;
      author: string | null;
      authorActive: number | null;
      authorAvatar: string | null;
    }[];
    const replyMap = new Map(
      (repliesRes.results as { post: string; n: number; activity: number; latest: number }[]).map(
        (row) => [row.post, row],
      ),
    );
    const handlesById = new Map(
      parseRows<Handle>(handlesRes as D1Result<{ data: string }>).map((h) => [h.id, h]),
    );

    await labelReferencesBatch(r, me, visibleSpaces, rawPosts, true);

    const list = rawPosts
      .map((row) => {
        const rep = replyMap.get(row.id);
        return {
          id: row.id,
          created: row.created,
          locked: row.locked,
          pinned: row.pinned,
          title: row.title,
          summary: row.summary,
          author: row.author,
          authorActive: row.authorActive,
          authorAvatar: row.authorAvatar,
          replies: rep?.n ?? 0,
          lastReply: rep?.latest ?? null,
          photo: pickFirstPhoto(row.entry, row.meta, row.attBlocks, handlesById),
          _sortActivity: order === "activity" ? (rep?.activity ?? row.published) : row.published,
        };
      })
      .sort((a, b) => {
        const ap = a.pinned ?? Infinity;
        const bp = b.pinned ?? Infinity;
        if (ap !== bp) return ap - bp;
        return b._sortActivity - a._sortActivity;
      })
      .map(({ _sortActivity: _, ...item }) => item);
    return tagRevision(list, r.revision);
  });
}

export async function readPost(env: Env, token: string, query: Query) {
  return readConsistent(env, async (r) => {
    const term = (query.filter ?? "").trim();
    const needsNarrow = query.view === "gallery" || (query.view === "table" && !!term);
    const defaultOldest =
      (!query.view || query.view === "discussion") &&
      (!query.order || query.order === "oldest") &&
      !query.cursor &&
      !query.target;

    const wave1Stmts: D1PreparedStatement[] = [
      r.actor(token),
      r.getStmt("post", query.id),
      r.listStmt("space"),
      r.sql(
        `SELECT id, seq_num AS seq, reply_to AS replyTo,
         (kind='anchor' OR trashed=1) AS unavailable FROM current
         WHERE kind IN ('entry','anchor') AND post=? ORDER BY seq_num`,
        query.id,
      ),
      r.sql("SELECT data FROM current WHERE kind='reaction' AND post=?", query.id),
      r.sql(
        "SELECT data FROM current WHERE kind='handle' AND post=? AND sub_kind='attachment'",
        query.id,
      ),
    ];
    let prefetchIdx = -1;
    let cardsIdx = -1;
    if (defaultOldest) {
      prefetchIdx = wave1Stmts.length;
      wave1Stmts.push(
        r.sql(
          "SELECT data FROM current WHERE kind='entry' AND post=? AND trashed=0 ORDER BY seq_num LIMIT 31",
          query.id,
        ),
      );
    } else {
      prefetchIdx = wave1Stmts.length;
      wave1Stmts.push(
        r.sql(
          "SELECT data FROM current WHERE kind='entry' AND post=? AND seq_num=1 AND trashed=0",
          query.id,
        ),
      );
      if (needsNarrow) {
        cardsIdx = wave1Stmts.length;
        const q = replyCardsSql(query.id);
        wave1Stmts.push(r.sql(q.sql, ...q.args));
      }
    }

    const wave1 = await r.batch(wave1Stmts);
    const me = requireActor(wave1[0] as D1Result<{ data: string }>);
    const post = parseRow<Post>(wave1[1] as D1Result<{ data: string }>);
    requireThat(post && !post.trashed);
    const allSpaces = parseRows<Space>(wave1[2] as D1Result<{ data: string }>);
    const space = allSpaces.find((s) => s.id === post.space);
    requireThat(space && canRead(space, me));
    const visibleSpaces = allSpaces.filter((s) => canRead(s, me)).map((s) => s.id);
    const index = (
      wave1[3].results as { id: string; seq: number; replyTo?: string; unavailable: number }[]
    )
      .filter((row) => row.seq <= post.last)
      .map((row) => ({ ...row, unavailable: Boolean(row.unavailable) }));
    const reactions = parseRows<Reaction>(wave1[4] as D1Result<{ data: string }>);
    const handles = parseRows<Handle>(wave1[5] as D1Result<{ data: string }>);
    const initialEntries =
      prefetchIdx >= 0
        ? parseRows<Entry>(wave1[prefetchIdx] as D1Result<{ data: string }>)
        : undefined;
    const cards = cardsIdx >= 0 ? (wave1[cardsIdx].results as ReplyCardRow[]) : undefined;

    return readPage(r, env.KEY, me, post, visibleSpaces, query, {
      index,
      initialEntries,
      reactions,
      handles,
      cards,
    });
  });
}

export async function citations(
  env: Env,
  token: string,
  { id, before }: { id: string; before?: number },
) {
  return readConsistent(env, async (r) => {
    const [actorRes, postRes, spacesRes, entriesRes] = await r.batch([
      r.actor(token),
      r.getStmt("post", id),
      r.listStmt("space"),
      r.sql(
        `SELECT id, seq_num AS seq, ${staticSummary} AS summary
         FROM current e WHERE kind='entry' AND post=? AND trashed=0 ORDER BY seq_num`,
        id,
      ),
    ]);
    const me = requireActor(actorRes as D1Result<{ data: string }>);
    const post = parseRow<Post>(postRes as D1Result<{ data: string }>);
    requireThat(post && !post.trashed);
    const allSpaces = parseRows<Space>(spacesRes as D1Result<{ data: string }>);
    const space = allSpaces.find((s) => s.id === post.space);
    requireThat(space && canRead(space, me));
    const visibleSpaces = allSpaces.filter((s) => canRead(s, me)).map((s) => s.id);
    const limit = before ?? post.last + 1;
    const results = (entriesRes.results as Pick<Entry, "id" | "seq" | "summary">[]).filter(
      (row) => row.seq < limit,
    );
    await labelReferencesBatch(r, me, visibleSpaces, results, true);
    return results;
  });
}

export async function revise(
  env: Env,
  token: string,
  input: { id: string; title?: string; version: number; blocks: unknown[] },
) {
  return memberTx(env, token, async (tx, me) => {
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
    const { blocks, plain, summary } = body(input.blocks, entry.blocks);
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
    await storeEntry(tx, next, plain);
    await signal(tx, space, next, entry);
  });
}

export async function history(env: Env, token: string, { id }: { id: string }) {
  return memberTx(env, token, async (tx, me) => {
    const entry = await tx.get("entry", id);
    requireThat(entry && !entry.trashed);
    await access(tx, me, entry.space);
    const parent = await tx.get("post", entry.post);
    requireThat(parent && !parent.trashed);
    const previous = await tx.list("edition", "source_ref=? ORDER BY since", id);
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
    const { targets, bylines } = await identify(tx, me, entry.post, versions);
    return { versions, assets: files, links, targets, bylines };
  });
}

export async function react(
  env: Env,
  token: string,
  { id, symbol, active }: { id: string; symbol: string; active: boolean },
) {
  return memberTx(env, token, async (tx, me) => {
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
  return memberTx(env, token, async (tx, me) => {
    const post = await tx.get("post", id);
    requireThat(post && !post.trashed);
    writable(await access(tx, me, post.space, true));
    if (!!post.locked === locked) return;
    const kind = locked ? "lock" : "unlock";
    tx.put("post", { ...post, locked });
    tx.audit(me.id, kind, id, post.space);
    const [first] = await tx.list("entry", "post=? AND seq_num=1", id);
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
  return memberTx(env, token, async (tx, me) => {
    const post = await tx.get("post", id);
    requireThat(post && !post.trashed);
    writable(await access(tx, me, post.space, true));
    if (!!post.pinned === pinned) return;
    if (pinned) {
      const current = await tx.list("post", "space=? AND pinned IS NOT NULL", post.space);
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
  const versionIds = Object.keys(query.versions);
  return readConsistent(env, async (r) => {
    const stmts: D1PreparedStatement[] = [
      r.actor(token),
      r.getStmt("post", id),
      r.listStmt("space"),
      r.sql(
        `SELECT id, min(seq_num) AS seq, count(*) AS count FROM current
         WHERE kind='entry' AND post=? AND seq_num>? AND trashed=0`,
        id,
        after,
      ),
      r.sql(
        `SELECT 1 FROM current WHERE since>? AND kind IN ('entry','anchor') AND post=? AND seq_num<=?
         UNION ALL SELECT 1 FROM current WHERE kind='member' AND since>? LIMIT 1`,
        through,
        id,
        after,
        through,
      ),
    ];
    if (versionIds.length) {
      stmts.push(
        r.sql(
          "SELECT data FROM current WHERE kind='item' AND removed IS NULL AND id IN (SELECT value FROM json_each(?))",
          JSON.stringify(versionIds),
        ),
      );
    }
    const wave1 = await r.batch(stmts);
    const me = requireActor(wave1[0] as D1Result<{ data: string }>);
    const post = parseRow<Post>(wave1[1] as D1Result<{ data: string }>);
    requireThat(post && !post.trashed);
    const allSpaces = parseRows<Space>(wave1[2] as D1Result<{ data: string }>);
    const space = allSpaces.find((s) => s.id === post.space);
    requireThat(space && canRead(space, me));
    const visibleSet = new Set(allSpaces.filter((s) => canRead(s, me)).map((s) => s.id));
    const next = wave1[3].results[0] as { id: string | null; count: number } | undefined;
    const changed = wave1[4].results.length > 0;
    const linkItems = versionIds.length
      ? parseRows<DriveItem>(wave1[5] as D1Result<{ data: string }>).filter((item) =>
          visibleSet.has(item.space),
        )
      : [];
    const linkMap = new Map(linkItems.map((i) => [i.id, i]));
    const stale = versionIds.some(
      (key) => query.versions[key] !== (linkMap.get(key)?.version ?? 0),
    );
    const reading =
      changed || stale || (post.reactionsThrough ?? 0) > through
        ? await readPage(
            r,
            env.KEY,
            me,
            { ...post, last: Math.min(after, post.last) },
            [...visibleSet],
            query,
            undefined,
            true,
          )
        : undefined;
    return {
      locked: !!post.locked,
      through: r.revision,
      count: next?.count ?? 0,
      first: next?.id ?? undefined,
      reading,
    };
  });
}

export async function myPosts(env: Env, token: string) {
  return readConsistent(env, async (r) => {
    const [actorRes, spacesRes, postsRes] = await r.batch([
      r.actor(token),
      r.listStmt("space"),
      r.sql(
        `SELECT p.id, p.created_at AS created,
         p.space AS space, e.title AS title,
         ${staticSummary} AS summary, e.id AS entry,
         json_extract(e.data,'$.meta') AS meta,
         CASE WHEN json_extract(e.data,'$.meta') IS NULL AND instr(e.data,'"attachment"')>0
           THEN json_extract(e.data,'$.blocks') END AS attBlocks
         FROM current s
         JOIN current m ON m.kind='member' AND m.id=s.member_ref
         JOIN current e ON e.kind='entry' AND e.author=m.id AND e.seq_num=1 AND e.trashed=0
         JOIN current p ON p.kind='post' AND p.id=e.post AND p.trashed=0
         WHERE s.kind='session' AND s.id=? AND s.expires>? AND m.active=1
         ORDER BY e.published DESC`,
        token,
        r.now,
      ),
    ]);
    const me = requireActor(actorRes as D1Result<{ data: string }>);
    const allSpaces = parseRows<Space>(spacesRes as D1Result<{ data: string }>);
    const visibleSet = new Set(allSpaces.filter((s) => canRead(s, me)).map((s) => s.id));
    const rows = (
      postsRes.results as {
        id: string;
        created: number;
        space: string;
        title: string;
        summary: string;
        entry: string;
        meta: string | null;
        attBlocks: string | null;
      }[]
    ).filter((row) => visibleSet.has(row.space));

    const attEntryIds = rows
      .filter((row) => row.attBlocks || row.meta?.includes('"attachments"'))
      .map((row) => row.entry);
    const handlesById = new Map<string, Handle>();
    if (attEntryIds.length) {
      const [hRes] = await r.batch([
        r.sql(
          "SELECT data FROM current WHERE kind='handle' AND owner IN (SELECT value FROM json_each(?))",
          JSON.stringify(attEntryIds),
        ),
      ]);
      for (const h of parseRows<Handle>(hRes as D1Result<{ data: string }>))
        handlesById.set(h.id, h);
    }
    await labelReferencesBatch(r, me, [...visibleSet], rows, true);
    const list = rows.map(({ entry, meta, attBlocks, ...row }) => ({
      ...row,
      photo: pickFirstPhoto(entry, meta, attBlocks, handlesById),
    }));
    return tagRevision(list, r.revision);
  });
}
