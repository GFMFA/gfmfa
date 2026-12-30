import type { Env } from "../cloudflare.config.ts";
import {
  batchMap,
  type Change,
  type DriveItemRow,
  readConsistent,
  requireThat,
  toDriveItem,
  transact,
} from "./database.ts";
import { ITEM_COLS } from "./drive.ts";
import { redact } from "./handles.ts";
import { COLLAB_SQL } from "./page.ts";
import type { Member, Removal } from "./records.ts";
import {
  access,
  memberTx,
  readAccess,
  spaceListStmts,
  steward,
  touchSpaceContent,
  writable,
} from "./scope.ts";
import { opaque } from "./secrets.ts";
import {
  canUndo,
  checkRemoval,
  DAY_MS,
  expireDriveTrash,
  notify,
  restoreDrive,
  scrubReasons,
  TRASH_ITEM_COLS,
  type TrashItemRow,
  toRecycled,
} from "./trash-drive.ts";
import { labelReferences, staticSummary } from "./view-index.ts";

export { eraseItem, notify, scrubItems, scrubReasons, trashItem } from "./trash-drive.ts";

export type Target = { kind: "post" | "entry"; id: string };

const TRASH_POST_COLS =
  "id, removal_id, kind, post_id, space_id, actor_id, steward, trashed_at, expires_at";

interface PostRow {
  id: string;
  space_id: string;
  last_seq: number;
  locked: number;
  pinned_at: number | null;
  trashed: number;
  updated_at: number;
}

interface EntryBrief {
  id: string;
  post_id: string;
  space_id: string;
  seq: number;
  author_id: string;
  trashed: number;
}

interface TrashPostRow {
  id: string;
  removal_id: string;
  kind: "post" | "entry";
  post_id: string;
  space_id: string;
  actor_id: string;
  steward: number;
  trashed_at: number;
  expires_at: number;
}

function toRemoval(row: TrashPostRow): Removal {
  return {
    id: row.id,
    removal: row.removal_id,
    kind: row.kind,
    post: row.post_id,
    space: row.space_id,
    actor: row.actor_id,
    steward: Boolean(row.steward),
    at: row.trashed_at,
    expires: row.expires_at,
  };
}

async function contribution(tx: Change, target: Target): Promise<EntryBrief | undefined> {
  const row =
    target.kind === "entry"
      ? await tx
          .sql(
            "SELECT id, post_id, space_id, seq, author_id, trashed FROM entries WHERE id = ?",
            target.id,
          )
          .first<EntryBrief>()
      : await tx
          .sql(
            "SELECT id, post_id, space_id, seq, author_id, trashed FROM entries WHERE post_id = ? AND seq = 1",
            target.id,
          )
          .first<EntryBrief>();
  return row ?? undefined;
}

export async function collaborative(tx: Change, postId: string, openingAuthor: string) {
  return !!(await tx.sql(COLLAB_SQL, postId, openingAuthor, tx.now).first());
}

async function authorize(tx: Change, me: Member, target: Target) {
  const entry = await contribution(tx, target);
  requireThat(entry || target.kind === "post");
  const post = await tx
    .sql(
      "SELECT id, space_id, last_seq, locked, pinned_at, trashed, updated_at FROM posts WHERE id = ?",
      entry?.post_id ?? target.id,
    )
    .first<PostRow>();
  requireThat(post);
  tx.advance(post.updated_at);
  const space = await access(tx, me, post.space_id);
  writable(space);
  const manages = steward(space, me);
  requireThat(me.id === entry?.author_id || manages);
  const shared = entry?.seq === 1 && (await collaborative(tx, post.id, entry.author_id));
  if (target.kind === "post")
    requireThat(!shared || manages, "已有其他成员的回复，请改用撤回主帖内容。", 409);
  else if (entry?.seq === 1 && !entry.trashed)
    requireThat(shared && entry.author_id === me.id, "请操作整篇帖子。", 409);
  return {
    entry,
    post,
    manages,
    moderation: me.id !== entry?.author_id || !!(shared && target.kind === "post"),
  };
}

async function affectedAuthors(
  tx: Change,
  postId: string,
  entry: EntryBrief | undefined,
  whole: boolean,
  includeTrash = false,
) {
  if (!whole && entry) return [entry.author_id];
  const rows = await tx
    .sql(
      "SELECT DISTINCT author_id AS author FROM entries WHERE post_id = ? AND (? OR trashed = 0)",
      postId,
      Number(includeTrash),
    )
    .all<{ author: string }>();
  return rows.results.map((row) => row.author);
}

export async function trash(env: Env, token: string, target: Target & { reason?: string }) {
  return memberTx(env, token, async (tx, me) => {
    const { entry, post, moderation, manages } = await authorize(tx, me, target);
    requireThat(!post.locked || manages, "帖子已锁定，暂时不能移入回收站。", 409);
    const whole = target.kind === "post";
    requireThat(!post.trashed && (whole || (entry && !entry.trashed)));
    tx.guard(
      "SELECT 1 FROM posts WHERE id = ? AND trashed = 0 AND locked = ? AND last_seq = ?",
      post.id,
      post.locked,
      post.last_seq,
    );
    if (whole && !manages) {
      tx.guard(`SELECT 1 WHERE NOT EXISTS (${COLLAB_SQL})`, post.id, me.id, tx.now);
    }
    const removal = opaque();
    tx.writes.push(
      tx.sql(
        `INSERT INTO trash_posts(${TRASH_POST_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        target.id,
        removal,
        target.kind,
        post.id,
        post.space_id,
        me.id,
        Number(moderation),
        tx.now,
        tx.now + 30 * DAY_MS,
      ),
    );
    if (moderation) {
      tx.audit(me.id, "trash", target.id, post.space_id);
      notify(
        tx,
        "trash",
        me.id,
        post.space_id,
        target.id,
        await affectedAuthors(tx, post.id, entry, whole),
        target.reason?.trim(),
      );
    }
    touchSpaceContent(tx, post.space_id);
    if (whole) {
      if (post.pinned_at !== null) tx.audit(me.id, "unpin", post.id, post.space_id);
      tx.writes.push(
        tx.sql(
          "UPDATE posts SET trashed = 1, quiet_through = ?, pinned_at = NULL, updated_at = ? WHERE id = ?",
          tx.mark,
          tx.mark,
          post.id,
        ),
      );
      return { removal };
    }
    requireThat(entry);
    tx.guard("SELECT 1 FROM entries WHERE id = ? AND trashed = 0", entry.id);
    tx.writes.push(
      tx.sql(
        "UPDATE entries SET trashed = 1, quiet_through = ?, updated_at = ? WHERE id = ?",
        tx.mark,
        tx.mark,
        entry.id,
      ),
    );
    if (entry.seq === 1) {
      tx.writes.push(tx.sql("DELETE FROM reactions WHERE entry_id = ?", entry.id));
    }
    return { removal };
  });
}

export async function restore(
  env: Env,
  token: string,
  { id, removal }: Pick<Removal, "id" | "removal">,
) {
  return memberTx(env, token, async (tx, me) => {
    const raw = await tx
      .sql(`SELECT ${TRASH_POST_COLS} FROM trash_posts WHERE id = ?`, id)
      .first<TrashPostRow>();
    if (!raw) return restoreDrive(tx, me, id, removal);
    const row = toRemoval(raw);
    requireThat(row.expires > tx.now);
    const space = await access(tx, me, row.space);
    writable(space);
    const manages = steward(space, me);
    requireThat(canUndo(row, me, manages));
    checkRemoval(row, removal);
    tx.guard("SELECT 1 FROM trash_posts WHERE id = ? AND removal_id = ?", row.id, row.removal);
    const post = await tx
      .sql(
        "SELECT id, space_id, last_seq, locked, pinned_at, trashed, updated_at FROM posts WHERE id = ?",
        row.post,
      )
      .first<PostRow>();
    requireThat(post);
    tx.advance(post.updated_at);
    requireThat(!post.locked || manages, "帖子已锁定，请先联系空间负责人。", 409);
    if (!manages) tx.guard("SELECT 1 FROM posts WHERE id = ? AND locked = 0", post.id);
    if (row.kind === "post") {
      tx.writes.push(
        tx.sql("UPDATE posts SET trashed = 0, updated_at = ? WHERE id = ?", tx.mark, post.id),
      );
    } else {
      requireThat(!post.trashed, "请先恢复所属帖子。", 409);
      tx.guard("SELECT 1 FROM posts WHERE id = ? AND trashed = 0", post.id);
      const entry = await tx.sql("SELECT id FROM entries WHERE id = ?", id).first();
      requireThat(entry);
      tx.writes.push(
        tx.sql("UPDATE entries SET trashed = 0, updated_at = ? WHERE id = ?", tx.mark, id),
      );
    }
    if (me.id !== row.actor || row.steward) tx.audit(me.id, "restore", row.id, row.space);
    tx.writes.push(tx.sql("DELETE FROM trash_posts WHERE id = ?", row.id));
    touchSpaceContent(tx, row.space);
  });
}

export async function bin(env: Env, token: string, { space }: { space: string }) {
  return readConsistent(env, async (r) => {
    const wave1 = await r.batch([
      r.actor(token),
      ...spaceListStmts(r, token),
      r.sql(
        `SELECT ${TRASH_POST_COLS} FROM trash_posts WHERE space_id = ? AND expires_at > ? ORDER BY trashed_at DESC`,
        space,
        r.now,
      ),
      r.sql(
        `SELECT ${TRASH_ITEM_COLS} FROM trash_items WHERE space_id = ? AND expires_at > ? ORDER BY trashed_at DESC`,
        space,
        r.now,
      ),
    ]);
    const {
      me,
      visibleSpaces,
      space: scope,
    } = readAccess(r, wave1[0], [wave1[1], wave1[2], wave1[3], wave1[4]], space);
    requireThat(scope);
    const manages = steward(scope, me);
    const allowed = (wave1[5].results as TrashPostRow[])
      .map(toRemoval)
      .filter((row) => canUndo(row, me, manages));
    const visible = (wave1[6].results as TrashItemRow[])
      .map(toRecycled)
      .filter((row) => canUndo(row, me, manages));
    if (!allowed.length && !visible.length) return [];
    const postIds = [...new Set(allowed.map((row) => row.post))];
    const entryIds = allowed.filter((row) => row.kind === "entry").map((row) => row.id);
    const itemIds = [
      ...new Set(visible.flatMap((row) => (row.parent ? [row.id, row.parent] : [row.id]))),
    ];
    const entryCols = `SELECT e.id, e.post_id AS post, e.seq, e.title, ${staticSummary} AS summary, e.trashed AS hidden FROM entries e`;
    const wave2 = await batchMap(
      r,
      {
        parents: postIds.length
          ? r.sql(
              "SELECT id, locked, trashed FROM posts WHERE id IN (SELECT value FROM json_each(?))",
              JSON.stringify(postIds),
            )
          : undefined,
        entries: entryIds.length
          ? r.sql(
              `${entryCols} WHERE e.id IN (SELECT value FROM json_each(?))`,
              JSON.stringify(entryIds),
            )
          : undefined,
        openings: postIds.length
          ? r.sql(
              `${entryCols} WHERE e.post_id IN (SELECT value FROM json_each(?)) AND e.seq = 1 AND e.trashed = 0`,
              JSON.stringify(postIds),
            )
          : undefined,
        items: itemIds.length
          ? r.sql(
              `SELECT ${ITEM_COLS} FROM drive_items WHERE id IN (SELECT value FROM json_each(?))`,
              JSON.stringify(itemIds),
            )
          : undefined,
      },
      !allowed.length,
    );
    const parents = new Map(
      ((wave2.parents?.results ?? []) as { id: string; locked: number; trashed: number }[]).map(
        (row) => [row.id, row],
      ),
    );
    type BinEntry = {
      id: string;
      post: string;
      seq: number;
      title: string;
      summary: string;
      hidden: number;
    };
    const rawEntries = [
      ...new Map(
        [
          ...((wave2.entries?.results ?? []) as BinEntry[]),
          ...((wave2.openings?.results ?? []) as BinEntry[]),
        ].map((row) => [row.id, row]),
      ).values(),
    ];
    const allowedIds = new Set(allowed.map((row) => row.id));
    const readablePosts = new Set(
      allowed
        .filter((row) => row.kind === "post" || !parents.get(row.post)?.trashed)
        .map((row) => row.post),
    );
    const results = rawEntries.filter(
      (e) => allowedIds.has(e.id) || (e.seq === 1 && !e.hidden && readablePosts.has(e.post)),
    );
    await labelReferences(r, visibleSpaces, results, true);
    const entriesById = new Map(results.map((row) => [row.id, row]));
    const openings = new Map(
      results.filter((row) => row.seq === 1 && !row.hidden).map((row) => [row.post, row]),
    );
    const posts = allowed.map((row) => {
      const head = openings.get(row.post);
      const item = row.kind === "post" ? head : entriesById.get(row.id);
      const kind =
        row.kind === "post" ? "帖子" : item?.seq === 1 ? "主帖内容" : `回复 #${item?.seq}`;
      const parent = parents.get(row.post);
      const restriction =
        parent?.trashed && row.kind === "entry"
          ? "请先恢复所属帖子。"
          : parent?.locked && !manages
            ? "帖子已锁定，请联系空间负责人。"
            : "";
      return {
        ...row,
        label: [kind, item?.title || item?.summary].filter(Boolean).join(" · "),
        context:
          item && item.seq > 1 && !parent?.trashed ? head?.title || head?.summary : undefined,
        restriction,
      };
    });
    const items = new Map(
      ((wave2.items?.results ?? []) as DriveItemRow[]).map((row) => [row.id, toDriveItem(row)]),
    );
    const entries = visible.map((row) => ({
      ...row,
      label: `${row.kind === "folder" ? "文件夹" : "文件"} · ${items.get(row.id)?.name}`,
      context: undefined,
      restriction: row.parent && items.get(row.parent)?.removed ? "请先恢复上级文件夹。" : "",
    }));
    return [...posts, ...entries].sort((a, b) => b.at - a.at);
  });
}

export type Permanent = Target & { removal?: string; fromTrash: boolean; confirm: boolean };

async function erasePostTarget(
  tx: Change,
  subject: string,
  postId: string,
  spaceId: string,
  whole: boolean,
) {
  const targets = whole
    ? (
        await tx.sql("SELECT id FROM entries WHERE post_id = ?", postId).all<{ id: string }>()
      ).results.map((r) => r.id)
    : [subject];
  redact(tx, targets);
  if (targets.length) {
    tx.writes.push(
      tx.sql(
        `UPDATE submissions SET space_id = NULL, post_id = NULL, entry_id = NULL, seq = NULL, fingerprint = NULL, redacted = 1
         WHERE entry_id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(targets),
      ),
    );
  }
  if (whole) {
    scrubReasons(tx, [postId, ...targets]);
    tx.writes.push(tx.sql("DELETE FROM posts WHERE id = ?", postId));
    return;
  }
  const entry = await tx
    .sql("SELECT id, seq, reply_to_id FROM entries WHERE id = ?", subject)
    .first<{ id: string; seq: number; reply_to_id: string | null }>();
  if (entry) {
    tx.writes.push(
      tx.sql(
        `INSERT OR REPLACE INTO entry_anchors(id, post_id, space_id, seq, reply_to_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        entry.id,
        postId,
        spaceId,
        entry.seq,
        entry.reply_to_id,
        tx.mark,
      ),
    );
    scrubReasons(tx, entry.seq === 1 ? [subject, postId] : [subject]);
  } else {
    scrubReasons(tx, [subject]);
  }
  tx.writes.push(
    tx.sql("DELETE FROM trash_posts WHERE id = ?", subject),
    tx.sql("DELETE FROM entries WHERE id = ?", subject),
  );
}

export async function erase(env: Env, token: string, input: Permanent) {
  return memberTx(env, token, async (tx, me) => {
    requireThat(input.confirm, "请确认永久删除。", 400);
    const { entry, post, manages, moderation } = await authorize(tx, me, input);
    const raw = await tx
      .sql(`SELECT ${TRASH_POST_COLS} FROM trash_posts WHERE id = ?`, input.id)
      .first<TrashPostRow>();
    const row = raw ? toRemoval(raw) : undefined;
    requireThat(
      input.fromTrash === !!row && (!row || (row.expires > tx.now && canUndo(row, me, manages))),
    );
    if (row) {
      checkRemoval(row, input.removal);
      tx.guard("SELECT 1 FROM trash_posts WHERE id = ? AND removal_id = ?", row.id, row.removal);
    }
    const whole = input.kind === "post";
    requireThat(whole || !post.trashed);
    tx.guard(
      "SELECT 1 FROM posts WHERE id = ? AND trashed = ? AND locked = ? AND last_seq = ?",
      post.id,
      post.trashed,
      post.locked,
      post.last_seq,
    );
    if (whole && !manages) {
      const moderated = await tx
        .sql(
          "SELECT 1 FROM trash_posts WHERE post_id = ? AND steward = 1 AND expires_at > ? LIMIT 1",
          post.id,
          tx.now,
        )
        .first();
      requireThat(!moderated, "有回复已由空间负责人移除，请联系空间负责人。", 403);
      tx.guard(`SELECT 1 WHERE NOT EXISTS (${COLLAB_SQL})`, post.id, me.id, tx.now);
      tx.guard(
        "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM trash_posts WHERE post_id = ? AND steward = 1 AND expires_at > ?)",
        post.id,
        tx.now,
      );
    }
    if (!whole) {
      requireThat(entry);
      tx.guard("SELECT 1 FROM entries WHERE id = ? AND trashed = ?", entry.id, entry.trashed);
    }
    if (input.fromTrash) requireThat(!post.locked || manages);
    const authors = moderation ? await affectedAuthors(tx, post.id, entry, whole, true) : [];
    await erasePostTarget(tx, input.id, post.id, post.space_id, whole);
    touchSpaceContent(tx, post.space_id);
    if (whole && post.pinned_at !== null) tx.audit(me.id, "unpin", post.id, post.space_id);
    if (moderation) {
      tx.audit(me.id, "purge", input.id, post.space_id);
      notify(tx, "purge", me.id, post.space_id, input.id, authors);
    }
  });
}

export async function expireTrash(env: Env, time: number, offline = false) {
  return transact(
    env,
    async (tx) => {
      const due = (
        await tx
          .sql(
            "SELECT id, removal_id, kind, post_id, space_id FROM trash_posts WHERE expires_at <= ? ORDER BY expires_at LIMIT 20",
            time,
          )
          .all<{
            id: string;
            removal_id: string;
            kind: "post" | "entry";
            post_id: string;
            space_id: string;
          }>()
      ).results;
      for (const row of due) {
        tx.guard(
          "SELECT 1 FROM trash_posts WHERE id = ? AND removal_id = ? AND expires_at <= ?",
          row.id,
          row.removal_id,
          time,
        );
        await erasePostTarget(tx, row.id, row.post_id, row.space_id, row.kind === "post");
        touchSpaceContent(tx, row.space_id);
      }
      const items = await expireDriveTrash(tx, time);
      return due.length + items;
    },
    offline,
  );
}
