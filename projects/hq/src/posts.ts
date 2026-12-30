import type { Env } from "../cloudflare.config.ts";
import { signal } from "./activity.ts";
import { type Block, body, elements, firstLine } from "./content.ts";
import {
  batchMap,
  type Change,
  parseRow,
  parseRows,
  readConsistent,
  requireThat,
  tagRevision,
} from "./database.ts";
import { resolveItems } from "./drive.ts";
import { type Asset, claimAttachments } from "./handles.ts";
import { checksum } from "./ledger.ts";
import { parsePostBase, postBaseStmts, type Query, readPage } from "./page.ts";
import { attachment as isAttachment, reference as isReference } from "./projections.ts";
import type { DriveItem, Entry, Handle, Member, Post, Space } from "./records.ts";
import { access, memberTx, readAccess, spaceTx, writable } from "./scope.ts";
import { opaque } from "./secrets.ts";
import {
  attribution,
  bylinesOf,
  computeEntryMeta,
  labelReferences,
  metaCols,
  parseEntryMeta,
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
  const stored: Entry = {
    ...entry,
    lead: firstLine(entry.blocks),
    meta: computeEntryMeta(entry.blocks),
  };
  requireThat(
    new TextEncoder().encode(JSON.stringify(stored)).byteLength <= 1_000_000,
    "每条内容上限为 1 MB，请精简文字或拆分回复。",
    413,
  );
  tx.put("entry", stored);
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
  for (const id of parseEntryMeta(rawMeta, rawBlocks, false).attachments) {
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
    const [actorRes, spacesRes, postsRes, repliesRes, handlesRes] = await r.batch([
      r.actor(token),
      r.listStmt("space"),
      r.sql(
        `SELECT p.id, p.created_at AS created,
         json_extract(p.data,'$.locked') AS locked, p.pinned AS pinned,
         p.published AS published,
         coalesce(e.title,'') AS title,
         coalesce(${staticSummary},'此内容不可用') AS summary,
         e.id AS entry, ${metaCols("e.data", ["attachment"], "attBlocks")},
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
        `SELECT h.data FROM current e
         JOIN current h ON h.kind='handle' AND h.owner=e.id
         WHERE e.kind='entry' AND e.space=? AND e.seq_num=1 AND e.trashed=0
         AND h.sub_kind='attachment'`,
        space,
      ),
    ]);
    const { visibleSpaces } = readAccess(actorRes, spacesRes, space);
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
    const handlesById = new Map(parseRows<Handle>(handlesRes).map((h) => [h.id, h]));

    await labelReferences(r, visibleSpaces, rawPosts, true);
    const sortKey = (row: (typeof rawPosts)[number]) =>
      order === "activity" ? (replyMap.get(row.id)?.activity ?? row.published) : row.published;
    const list = rawPosts
      .sort((a, b) => (a.pinned ?? Infinity) - (b.pinned ?? Infinity) || sortKey(b) - sortKey(a))
      .map(({ entry, meta, attBlocks, published: _, ...row }) => {
        const rep = replyMap.get(row.id);
        return {
          ...row,
          replies: rep?.n ?? 0,
          lastReply: rep?.latest ?? null,
          photo: pickFirstPhoto(entry, meta, attBlocks, handlesById),
        };
      });
    return tagRevision(list, r.revision);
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
      r.getStmt("post", query.id),
      r.listStmt("space"),
      ...postBaseStmts(r, query.id, { narrowView, defaultOldest }),
    ]);
    const post = parseRow<Post>(wave1[1]);
    requireThat(post && !post.trashed);
    const { me, visibleSpaces } = readAccess(wave1[0], wave1[2], post.space);
    const preload = parsePostBase(wave1, 3, post.last, !!narrowView);
    return readPage(r, env.KEY, me, post, visibleSpaces, query, preload);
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
    const post = parseRow<Post>(postRes);
    requireThat(post && !post.trashed);
    const { visibleSpaces } = readAccess(actorRes, spacesRes, post.space);
    const limit = before ?? post.last + 1;
    const results = (entriesRes.results as Pick<Entry, "id" | "seq" | "summary">[]).filter(
      (row) => row.seq < limit,
    );
    await labelReferences(r, visibleSpaces, results, true);
    return results;
  });
}

function entryTx<T>(
  env: Env,
  token: string,
  id: string,
  lockMsg: string,
  plan: (tx: Change, me: Member, entry: Entry, space: Space, parent: Post) => Promise<T>,
) {
  return memberTx(env, token, async (tx, me) => {
    const entry = await tx.get("entry", id);
    requireThat(entry && !entry.trashed);
    const space = await access(tx, me, entry.space);
    writable(space);
    const parent = await tx.get("post", entry.post);
    requireThat(parent && !parent.trashed);
    requireThat(!parent.locked, lockMsg, 409);
    return plan(tx, me, entry, space, parent);
  });
}

export async function revise(
  env: Env,
  token: string,
  input: { id: string; title?: string; version: number; blocks: unknown[] },
) {
  return entryTx(
    env,
    token,
    input.id,
    "帖子已锁定，暂时不能编辑。",
    async (tx, me, entry, space) => {
      requireThat(me.id === entry.author && (entry.seq === 1 || input.title === undefined));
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
    },
  );
}

export async function history(env: Env, token: string, { id }: { id: string }) {
  return readConsistent(env, async (r) => {
    const [actorRes, entryRes, spacesRes, edRes] = await r.batch([
      r.actor(token),
      r.getStmt("entry", id),
      r.listStmt("space"),
      r.listStmt("edition", "source_ref=? ORDER BY since", id),
    ]);
    const entry = parseRow<Entry>(entryRes);
    requireThat(entry && !entry.trashed);
    const { visibleSpaces } = readAccess(actorRes, spacesRes, entry.space);
    const versions = [...parseRows<Entry>(edRes), entry];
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
        post: r.getStmt("post", entry.post),
        handles: handleIds.length ? r.inStmt("handle", handleIds) : undefined,
        links: linkIds.length ? r.itemsIn(linkIds, visibleSpaces) : undefined,
        targets: targetIds.length
          ? r.sql(
              `SELECT id, author, seq_num AS seq, ${staticSummary} AS summary
               FROM current e WHERE kind='entry' AND post=? AND trashed=0
               AND id IN (SELECT value FROM json_each(?))`,
              entry.post,
              JSON.stringify([...new Set(targetIds)]),
            )
          : undefined,
        members: memberIds.length ? r.inStmt("member", memberIds) : undefined,
      },
      !targetIds.length,
    );
    const parent = wave2.post ? parseRow<Post>(wave2.post) : undefined;
    requireThat(parent && !parent.trashed);
    const assets: Record<string, Asset> = Object.fromEntries(
      (wave2.handles ? parseRows<Handle>(wave2.handles) : [])
        .filter((h) => h.kind === "attachment" && h.owner === entry.id)
        .map(({ id: hid, name, bytes, mime }) => [hid, { id: hid, name, bytes, mime }]),
    );
    const links: Record<string, DriveItem> = Object.fromEntries(
      (wave2.links ? parseRows<DriveItem>(wave2.links) : []).map((i) => [i.id, i]),
    );
    const targetRows = (wave2.targets?.results ?? []) as Pick<
      Entry,
      "author" | "id" | "seq" | "summary"
    >[];
    const members = wave2.members ? parseRows<Member>(wave2.members) : [];
    const extraAuthors = targetRows
      .map((t) => t.author)
      .filter((a) => !members.some((m) => m.id === a));
    const needsLabels = targetRows.some((t) => !t.summary);
    if (extraAuthors.length) {
      const [extraRes] = await r.batch([r.inStmt("member", extraAuthors)], {
        verify: !needsLabels,
      });
      members.push(...parseRows<Member>(extraRes));
    }
    await labelReferences(r, visibleSpaces, targetRows, true);
    const targets = Object.fromEntries(targetRows.map((row) => [row.id, row]));
    return { versions, assets, links, targets, bylines: bylinesOf(members) };
  });
}

export async function react(
  env: Env,
  token: string,
  { id, symbol, active }: { id: string; symbol: string; active: boolean },
) {
  return entryTx(env, token, id, "帖子已锁定，暂时不能回应。", async (tx, me, entry, _, parent) => {
    requireThat(["👍", "👀", "❤", "🎉", "🤔"].includes(symbol));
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

function stewardPost(
  env: Env,
  token: string,
  id: string,
  plan: (tx: Change, me: Member, post: Post) => Promise<void>,
) {
  return memberTx(env, token, async (tx, me) => {
    const post = await tx.get("post", id);
    requireThat(post && !post.trashed);
    writable(await access(tx, me, post.space, true));
    await plan(tx, me, post);
  });
}

export async function lock(
  env: Env,
  token: string,
  { id, locked, reason }: { id: string; locked: boolean; reason?: string },
) {
  return stewardPost(env, token, id, async (tx, me, post) => {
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
  return stewardPost(env, token, id, async (tx, me, post) => {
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
    if (versionIds.length) stmts.push(r.inStmt("item", versionIds, "removed IS NULL"));
    const wave1 = await r.batch(stmts);
    const post = parseRow<Post>(wave1[1]);
    requireThat(post && !post.trashed);
    const { me, visibleSpaces } = readAccess(wave1[0], wave1[2], post.space);
    const visibleSet = new Set(visibleSpaces);
    const next = wave1[3].results[0] as { id: string | null; count: number } | undefined;
    const linkItems = versionIds.length
      ? parseRows<DriveItem>(wave1[5]).filter((item) => visibleSet.has(item.space))
      : [];
    const linkMap = new Map(linkItems.map((i) => [i.id, i]));
    const stale = versionIds.some(
      (key) => query.versions[key] !== (linkMap.get(key)?.version ?? 0),
    );
    const reading =
      wave1[4].results.length > 0 || stale || (post.reactionsThrough ?? 0) > through
        ? await readPage(
            r,
            env.KEY,
            me,
            { ...post, last: Math.min(after, post.last) },
            visibleSpaces,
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
         ${metaCols("e.data", ["attachment"], "attBlocks")}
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
    const { visibleSpaces } = readAccess(actorRes, spacesRes);
    const visibleSet = new Set(visibleSpaces);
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
      const needsLabels = rows.some((row) => !row.summary);
      const [hRes] = await r.batch(
        [
          r.sql(
            "SELECT data FROM current WHERE kind='handle' AND owner IN (SELECT value FROM json_each(?))",
            JSON.stringify(attEntryIds),
          ),
        ],
        { verify: !needsLabels },
      );
      for (const h of parseRows<Handle>(hRes)) handlesById.set(h.id, h);
    }
    await labelReferences(r, visibleSpaces, rows, true);
    const list = rows.map(({ entry, meta, attBlocks, ...row }) => ({
      ...row,
      photo: pickFirstPhoto(entry, meta, attBlocks, handlesById),
    }));
    return tagRevision(list, r.revision);
  });
}
