import type { Env } from "../cloudflare.config.ts";
import { signal } from "./activity.ts";
import { type Block, body, elements, firstLine } from "./content.ts";
import { type Change, requireThat } from "./database.ts";
import { resolveItems } from "./drive.ts";
import { claimAttachments } from "./handles.ts";
import { ENTRY_COLS, type EntryRow, toEntry } from "./page.ts";
import { POST_COLS, type PostRow, toPost } from "./post-reads.ts";
import { reference as isReference } from "./projections.ts";
import type { Entry, Member, Post, Space } from "./records.ts";
import { access, memberTx, spaceTx, touchSpaceContent, writable } from "./scope.ts";
import { checksum, opaque } from "./secrets.ts";
import { computeEntryMeta } from "./view-index.ts";

export { changes, citations, history, myPosts, posts, readPost } from "./post-reads.ts";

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
  for (const link of links) {
    tx.guard(
      "SELECT 1 FROM drive_items WHERE id = ? AND removed_root_id IS NULL",
      link.data.target,
    );
  }
  const previousTargets = new Set(
    elements(previous).flatMap((item) => (item.kind === "citation" ? [item.entry] : [])),
  );
  const ids = elements(blocks).flatMap((item) =>
    item.kind === "citation" && !previousTargets.has(item.entry) ? [item.entry] : [],
  );
  if (replyTo) ids.push(replyTo);
  if (!ids.length) return;
  const unique = [...new Set(ids)];
  const targets = (
    await tx
      .sql(
        "SELECT id, post_id, seq, trashed FROM entries WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify(unique),
      )
      .all<{ id: string; post_id: string; seq: number; trashed: number }>()
  ).results;
  requireThat(
    targets.length === unique.length &&
      targets.every((row) => !row.trashed && row.post_id === post && row.seq < seq),
  );
  for (const target of targets) {
    tx.guard("SELECT 1 FROM entries WHERE id = ? AND post_id = ? AND trashed = 0", target.id, post);
  }
}

async function prepareEntry(tx: Change, entry: Entry, plain: string) {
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
  return stored;
}

export async function publish(env: Env, token: string, input: Submission) {
  return spaceTx(env, token, input.space, {}, async (tx, me, space) => {
    const key = await checksum(JSON.stringify([me.id, input.operation]));
    const fingerprint = await checksum(
      JSON.stringify([input.post, input.replyTo, input.title?.trim() ?? "", input.blocks]),
    );
    const retry = await tx
      .sql(
        "SELECT space_id, post_id, entry_id, seq, fingerprint, redacted FROM submissions WHERE id = ?",
        key,
      )
      .first<{
        space_id: string | null;
        post_id: string | null;
        entry_id: string | null;
        seq: number | null;
        fingerprint: string | null;
        redacted: number;
      }>();
    if (retry) {
      requireThat(
        !retry.redacted &&
          retry.space_id === space.id &&
          retry.post_id &&
          retry.entry_id &&
          retry.seq,
      );
      requireThat(
        retry.fingerprint === fingerprint,
        "之前的内容已发布。请复制当前草稿，再编辑已发布的内容。",
        409,
      );
      return { post: retry.post_id, entry: retry.entry_id, seq: retry.seq };
    }
    writable(space);
    const { blocks, plain, summary } = body(input.blocks);
    const post = input.post ?? opaque();
    const currentRow = input.post
      ? await tx.sql(`SELECT ${POST_COLS} FROM posts WHERE id = ?`, post).first<PostRow>()
      : null;
    const current = currentRow ? toPost(currentRow) : undefined;
    if (current) tx.advance(current.updatedAt);
    if (input.post) requireThat(current?.space === space.id && !current.trashed && !input.title);
    requireThat(!current?.locked, "帖子已锁定，暂时不能回复。", 409);
    const seq = (current?.last ?? 0) + 1;
    await checkTargets(tx, me, post, seq, blocks, input.replyTo);
    tx.guard(
      "SELECT 1 FROM spaces WHERE id = ? AND content_version = ?",
      space.id,
      space.contentVersion ?? 1,
    );
    const entry = opaque();
    if (current) {
      tx.guard(
        "SELECT 1 FROM posts WHERE id = ? AND trashed = 0 AND locked = 0 AND last_seq = ?",
        post,
        current.last,
      );
      tx.writes.push(
        tx.sql(
          "UPDATE posts SET last_seq = ?, activity_at = ?, updated_at = ? WHERE id = ?",
          seq,
          tx.mark,
          tx.mark,
          post,
        ),
      );
    } else {
      tx.writes.push(
        tx.sql(
          `INSERT INTO posts(id, space_id, created_at, published_at, activity_at, last_seq, locked, pinned_at, trashed, quiet_through, reactions_through, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 0, NULL, 0, 0, 0, ?)`,
          post,
          space.id,
          tx.now,
          tx.mark,
          tx.mark,
          tx.mark,
        ),
      );
    }
    const row: Entry = {
      id: entry,
      published: tx.mark,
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
    const stored = await prepareEntry(tx, row, plain);
    tx.writes.push(
      tx.sql(
        `INSERT INTO entries(
          id, post_id, space_id, seq, author_id, reply_to_id, title, blocks, summary,
          lead, meta, created_at, published_at, edited_at, updated_at, version, trashed, quiet_through
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, 0)`,
        stored.id,
        stored.post,
        stored.space,
        stored.seq,
        stored.author,
        stored.replyTo ?? null,
        stored.title,
        JSON.stringify(stored.blocks),
        stored.summary,
        stored.lead ? JSON.stringify(stored.lead) : null,
        stored.meta ? JSON.stringify(stored.meta) : null,
        stored.created,
        stored.published,
        tx.mark,
      ),
    );
    await signal(tx, space, stored);
    touchSpaceContent(tx, space.id);
    const result = { post, entry, seq };
    tx.writes.push(
      tx.sql(
        "INSERT INTO submissions(id, space_id, post_id, entry_id, seq, fingerprint, redacted) VALUES (?, ?, ?, ?, ?, ?, 0)",
        key,
        space.id,
        post,
        entry,
        seq,
        fingerprint,
      ),
    );
    return result;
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
    const entryRow = await tx
      .sql(`SELECT ${ENTRY_COLS} FROM entries WHERE id = ?`, id)
      .first<EntryRow>();
    const entry = entryRow ? toEntry(entryRow) : undefined;
    requireThat(entry && !entry.trashed);
    const space = await access(tx, me, entry.space);
    writable(space);
    const postRow = await tx
      .sql(`SELECT ${POST_COLS} FROM posts WHERE id = ?`, entry.post)
      .first<PostRow>();
    const parent = postRow ? toPost(postRow) : undefined;
    requireThat(parent && !parent.trashed);
    tx.advance(parent.updatedAt);
    requireThat(!parent.locked, lockMsg, 409);
    tx.guard("SELECT 1 FROM entries WHERE id = ? AND trashed = 0", entry.id);
    tx.guard("SELECT 1 FROM posts WHERE id = ? AND trashed = 0 AND locked = 0", parent.id);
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
      tx.guard(
        "SELECT 1 FROM entries WHERE id = ? AND version = ? AND trashed = 0",
        entry.id,
        entry.version,
      );
      const { blocks, plain, summary } = body(input.blocks, entry.blocks);
      await checkTargets(tx, me, entry.post, entry.seq, blocks, undefined, entry.blocks);
      tx.writes.push(
        tx.sql(
          `INSERT INTO entry_editions(
            id, entry_id, post_id, space_id, seq, author_id, reply_to_id, title, blocks,
            summary, lead, meta, created_at, published_at, edited_at, version, archived_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          opaque(),
          entry.id,
          entry.post,
          entry.space,
          entry.seq,
          entry.author,
          entry.replyTo ?? null,
          entry.title,
          JSON.stringify(entry.blocks),
          entry.summary,
          entry.lead ? JSON.stringify(entry.lead) : null,
          entry.meta ? JSON.stringify(entry.meta) : null,
          entry.created,
          entry.published,
          entry.edited ?? null,
          entry.version,
          tx.now,
        ),
      );
      const next: Entry = {
        ...entry,
        blocks,
        summary,
        title: input.title?.trim() ?? entry.title,
        edited: tx.now,
        version: entry.version + 1,
      };
      const stored = await prepareEntry(tx, next, plain);
      tx.writes.push(
        tx.sql(
          `UPDATE entries
           SET title = ?, blocks = ?, summary = ?, lead = ?, meta = ?,
               edited_at = ?, updated_at = ?, version = ?
           WHERE id = ?`,
          stored.title,
          JSON.stringify(stored.blocks),
          stored.summary,
          stored.lead ? JSON.stringify(stored.lead) : null,
          stored.meta ? JSON.stringify(stored.meta) : null,
          stored.edited ?? tx.now,
          tx.mark,
          stored.version,
          stored.id,
        ),
      );
      await signal(tx, space, stored, entry);
      touchSpaceContent(tx, space.id);
    },
  );
}

export async function react(
  env: Env,
  token: string,
  { id, symbol, active }: { id: string; symbol: string; active: boolean },
) {
  return entryTx(env, token, id, "帖子已锁定，暂时不能回应。", async (tx, me, entry, _, parent) => {
    requireThat(["👍", "👀", "❤", "🎉", "🤔"].includes(symbol));
    const current = await tx
      .sql(
        "SELECT 1 FROM reactions WHERE entry_id = ? AND member_id = ? AND symbol = ?",
        id,
        me.id,
        symbol,
      )
      .first();
    if (Boolean(current) === active) return;
    tx.writes.push(
      tx.sql(
        "UPDATE posts SET reactions_through = ?, updated_at = ? WHERE id = ?",
        tx.mark,
        tx.mark,
        parent.id,
      ),
    );
    touchSpaceContent(tx, parent.space);
    if (!active) {
      tx.writes.push(
        tx.sql(
          "DELETE FROM reactions WHERE entry_id = ? AND member_id = ? AND symbol = ?",
          id,
          me.id,
          symbol,
        ),
      );
    } else {
      tx.writes.push(
        tx.sql(
          "INSERT OR IGNORE INTO reactions(entry_id, member_id, symbol, post_id, space_id) VALUES (?, ?, ?, ?, ?)",
          id,
          me.id,
          symbol,
          entry.post,
          entry.space,
        ),
      );
    }
  });
}

function stewardPost(
  env: Env,
  token: string,
  id: string,
  plan: (tx: Change, me: Member, post: Post) => Promise<void>,
) {
  return memberTx(env, token, async (tx, me) => {
    const postRow = await tx
      .sql(`SELECT ${POST_COLS} FROM posts WHERE id = ?`, id)
      .first<PostRow>();
    const post = postRow ? toPost(postRow) : undefined;
    requireThat(post && !post.trashed);
    tx.advance(post.updatedAt);
    writable(await access(tx, me, post.space, true));
    tx.guard("SELECT 1 FROM posts WHERE id = ? AND trashed = 0", post.id);
    await plan(tx, me, post);
  });
}

export async function lock(
  env: Env,
  token: string,
  { id, locked, reason }: { id: string; locked: boolean; reason?: string },
) {
  return stewardPost(env, token, id, async (tx, me, post) => {
    if (Boolean(post.locked) === locked) return;
    const kind = locked ? "lock" : "unlock";
    tx.writes.push(
      tx.sql(
        "UPDATE posts SET locked = ?, updated_at = ? WHERE id = ?",
        Number(locked),
        tx.mark,
        id,
      ),
    );
    touchSpaceContent(tx, post.space);
    tx.audit(me.id, kind, id, post.space);
    const first = await tx
      .sql("SELECT author_id FROM entries WHERE post_id = ? AND seq = 1", id)
      .first<{ author_id: string }>();
    if (first?.author_id && first.author_id !== me.id) {
      tx.writes.push(
        tx.sql(
          "INSERT INTO notices(id, recipient_id, kind, space_id, target_id, reason, mark, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          opaque(),
          first.author_id,
          kind,
          post.space,
          id,
          reason?.trim() ?? null,
          tx.mark,
          tx.now,
        ),
      );
    }
  });
}

export async function pin(
  env: Env,
  token: string,
  { id, pinned }: { id: string; pinned: boolean },
) {
  return stewardPost(env, token, id, async (tx, me, post) => {
    if (Boolean(post.pinned) === pinned) return;
    if (pinned) {
      const count = await tx
        .sql(
          "SELECT count(*) AS n FROM posts WHERE space_id = ? AND trashed = 0 AND pinned_at IS NOT NULL",
          post.space,
        )
        .first<{ n: number }>();
      requireThat((count?.n ?? 0) < 3, "已置顶 3 篇帖子，请先取消置顶其中一篇。", 409);
      tx.postGuard(
        "SELECT 1 WHERE (SELECT count(*) FROM posts WHERE space_id = ? AND trashed = 0 AND pinned_at IS NOT NULL) <= 3",
        post.space,
      );
    }
    tx.writes.push(
      tx.sql(
        "UPDATE posts SET pinned_at = ?, updated_at = ? WHERE id = ?",
        pinned ? tx.mark : null,
        tx.mark,
        id,
      ),
    );
    touchSpaceContent(tx, post.space);
    tx.audit(me.id, pinned ? "pin" : "unpin", id, post.space);
  });
}
