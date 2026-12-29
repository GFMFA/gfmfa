import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { type Change, requireThat, transact } from "./database.ts";
import { ancestors, uniqueName } from "./drive.ts";
import { redact } from "./handles.ts";
import type { Effect } from "./ledger.ts";
import type { DriveItem, Entry, Member, Post, Removal } from "./records.ts";
import { access, steward, writable } from "./scope.ts";
import { opaque } from "./secrets.ts";
import { labelReferences, staticSummary } from "./view-index.ts";

export type Target = { kind: "post" | "entry"; id: string };

const day = 86400000;
async function contribution(tx: Change, target: Target) {
  if (target.kind === "entry") return tx.get("entry", target.id);
  return (
    await tx.list(
      "entry",
      "json_extract(data,'$.post')=? AND json_extract(data,'$.seq')=1",
      target.id,
    )
  )[0];
}

export async function collaborative(tx: Change, post: Post, opening: Entry) {
  const result = await tx
    .sql(
      `SELECT 1 FROM current e LEFT JOIN current t ON t.kind='trash' AND t.id=e.id
  WHERE e.kind='entry' AND json_extract(e.data,'$.post')=?
    AND json_extract(e.data,'$.author')!=? AND (t.id IS NULL OR json_extract(t.data,'$.expires')>?) LIMIT 1`,
      post.id,
      opening.author,
      tx.now,
    )
    .first();
  return !!result;
}

async function authorize(tx: Change, me: Member, target: Target) {
  const entry = await contribution(tx, target);
  requireThat(entry || target.kind === "post");
  const post = await tx.get("post", entry?.post ?? target.id);
  requireThat(post);
  const space = await access(tx, me, post.space);
  writable(space);
  const manages = steward(space, me);
  requireThat(me.id === entry?.author || manages);
  const shared = entry?.seq === 1 && (await collaborative(tx, post, entry));
  if (target.kind === "post")
    requireThat(!shared || manages, "已有其他成员的回复，请改用撤回主帖内容。", 409);
  else if (entry?.seq === 1 && !entry.trashed)
    requireThat(shared && entry.author === me.id, "请操作整篇帖子。", 409);
  return {
    entry,
    post,
    manages,
    moderation: me.id !== entry?.author || !!(shared && target.kind === "post"),
  };
}

function canUndo(row: Pick<Removal, "actor" | "steward">, me: Member, manages: boolean) {
  return manages || (!row.steward && row.actor === me.id);
}

function checkRemoval(row: Pick<Removal, "removal">, removal?: string) {
  requireThat(row.removal === removal, "回收站内容已变化，请刷新后重新确认。", 409);
}

export function notify(
  tx: Change,
  kind: "trash" | "purge",
  by: string,
  space: string,
  id: string,
  recipients: string[],
  reason?: string,
) {
  for (const recipient of new Set(recipients)) {
    if (recipient !== by)
      tx.put("notice", {
        id: opaque(),
        recipient,
        space,
        kind,
        target: id,
        reason,
        revision: tx.revision + 1,
        at: tx.now,
      });
  }
}

async function affectedAuthors(
  tx: Change,
  post: Post,
  entry: Entry | undefined,
  whole: boolean,
  includeTrash = false,
) {
  if (!whole && entry) return [entry.author];
  const rows = await tx
    .sql(
      `SELECT DISTINCT json_extract(data,'$.author') AS author FROM current
  WHERE kind='entry' AND json_extract(data,'$.post')=? AND (? OR NOT coalesce(json_extract(data,'$.trashed'),0))`,
      post.id,
      Number(includeTrash),
    )
    .all<{ author: string }>();
  return rows.results.map((row) => row.author);
}

export async function trash(env: Env, token: string, target: Target & { reason?: string }) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const { entry, post, moderation, manages } = await authorize(tx, me, target);
    requireThat(!post.locked || manages, "帖子已锁定，暂时不能移入回收站。", 409);
    const whole = target.kind === "post";
    requireThat(!post.trashed && (whole || (entry && !entry.trashed)));
    const removal = opaque();
    tx.put("trash", {
      removal,
      id: target.id,
      kind: target.kind,
      post: post.id,
      space: post.space,
      actor: me.id,
      steward: moderation,
      at: tx.now,
      expires: tx.now + 30 * day,
    });
    if (moderation) {
      tx.audit(me.id, "trash", target.id, post.space);
      notify(
        tx,
        "trash",
        me.id,
        post.space,
        target.id,
        await affectedAuthors(tx, post, entry, whole),
        target.reason?.trim(),
      );
    }
    if (whole) {
      if (post.pinned) tx.audit(me.id, "unpin", post.id, post.space);
      tx.put("post", { ...post, trashed: true, quietThrough: tx.revision + 1, pinned: undefined });
      return { removal };
    }
    requireThat(entry);
    tx.put("entry", { ...entry, quietThrough: tx.revision + 1, trashed: true });
    if (entry.seq === 1)
      tx.writes.push(
        tx.sql(
          "DELETE FROM records WHERE kind='reaction' AND json_extract(data,'$.entry')=?",
          entry.id,
        ),
      );
    return { removal };
  });
}

export async function restore(
  env: Env,
  token: string,
  { id, removal }: Pick<Removal, "id" | "removal">,
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const row = await tx.get("trash", id);
    if (!row) return restoreDrive(tx, me, id, removal);
    requireThat(row.expires > tx.now);
    const space = await access(tx, me, row.space);
    writable(space);
    requireThat(canUndo(row, me, steward(space, me)));
    checkRemoval(row, removal);
    const post = await tx.get("post", row.post);
    requireThat(post);
    requireThat(!post.locked || steward(space, me), "帖子已锁定，请先联系空间负责人。", 409);
    if (row.kind === "post") {
      tx.put("post", { ...post, trashed: false });
    } else {
      requireThat(!post.trashed, "请先恢复所属帖子。", 409);
      const entry = await tx.get("entry", id);
      requireThat(entry);
      tx.put("entry", { ...entry, trashed: false });
    }
    if (me.id !== row.actor || row.steward) tx.audit(me.id, "restore", row.id, row.space);
    tx.remove("trash", row.id);
  });
}

export async function bin(env: Env, token: string, { space }: { space: string }) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const scope = await access(tx, me, space);
    const rows = await tx.list(
      "trash",
      "json_extract(data,'$.space')=? AND json_extract(data,'$.expires')>? ORDER BY since DESC",
      space,
      tx.now,
    );
    const allowed = rows.filter((row) => canUndo(row, me, steward(scope, me)));
    const parents = new Map(
      (
        await tx.list(
          "post",
          "id IN (SELECT value FROM json_each(?))",
          JSON.stringify(allowed.map((row) => row.post)),
        )
      ).map((row) => [row.id, row]),
    );
    const readable = allowed
      .filter((row) => row.kind === "post" || !parents.get(row.post)?.trashed)
      .map((row) => row.post);
    const ids = JSON.stringify(allowed.map((row) => row.id));
    const { results } = await tx
      .sql(
        `SELECT e.id,json_extract(e.data,'$.post') AS post,json_extract(e.data,'$.seq') AS seq,
    json_extract(e.data,'$.title') AS title,${staticSummary} AS summary,json_extract(e.data,'$.trashed') AS hidden
    FROM current e WHERE e.kind='entry' AND (e.id IN (SELECT value FROM json_each(?)) OR
      (json_extract(e.data,'$.seq')=1 AND json_extract(e.data,'$.post') IN (SELECT value FROM json_each(?))
      AND NOT coalesce(json_extract(e.data,'$.trashed'),0)))`,
        ids,
        JSON.stringify(readable),
      )
      .all<{
        id: string;
        post: string;
        seq: number;
        title: string;
        summary: string;
        hidden: number | null;
      }>();
    await labelReferences(tx, me, results);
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
          : parent?.locked && !steward(scope, me)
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
    const recycled = await tx.list(
      "recycled",
      "json_extract(data,'$.space')=? AND json_extract(data,'$.expires')>?",
      space,
      tx.now,
    );
    const visible = recycled.filter((row) => canUndo(row, me, steward(scope, me)));
    if (!visible.length) return posts;
    const involved = await tx.list(
      "item",
      "id IN (SELECT value FROM json_each(?))",
      JSON.stringify(visible.flatMap((r) => [r.id, r.parent])),
    );
    const items = new Map(involved.map((item) => [item.id, item]));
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
type Erasure = Extract<Effect, { kind: "erase" }>;

export function scrubReasons(tx: Change, targets: string[]) {
  tx.writes.push(
    tx.sql(
      `UPDATE records SET data=json_remove(data,'$.reason') WHERE kind='notice'
  AND json_extract(data,'$.target') IN (SELECT value FROM json_each(?))`,
      JSON.stringify(targets),
    ),
  );
}

export async function scrub(tx: Change, plan: Erasure) {
  redact(tx, plan.targets);
  tx.writes.push(
    tx.sql(
      `UPDATE records SET data=json_object('id',id,'state','REDACTED')
     WHERE kind='submission' AND json_extract(data,'$.entry') IN (SELECT value FROM json_each(?))`,
      JSON.stringify(plan.targets),
    ),
  );
  if (plan.whole) {
    tx.forget("post", plan.post);
    tx.forget("trash", plan.post);
    tx.writes.push(
      tx.sql(
        `DELETE FROM records WHERE kind IN ('entry','anchor','trash','edition','reaction','read','alert')
     AND json_extract(data,'$.post')=?`,
        plan.post,
      ),
    );
    scrubReasons(tx, [plan.post, ...plan.targets]);
    return;
  }
  const targets = JSON.stringify(plan.targets);
  const anchors = await tx
    .sql(
      `SELECT id,json_extract(data,'$.seq') AS seq,json_extract(data,'$.replyTo') AS replyTo
  FROM current WHERE kind='entry' AND id IN (SELECT value FROM json_each(?))`,
      targets,
    )
    .all<{ id: string; seq: number; replyTo: string | null }>();
  for (const row of anchors.results) {
    if (!plan.whole)
      tx.put("anchor", {
        id: row.id,
        post: plan.post,
        space: plan.space,
        seq: row.seq,
        replyTo: row.replyTo ?? undefined,
      });
  }
  const reasons = anchors.results.some((row) => row.seq === 1)
    ? [...plan.targets, plan.post]
    : plan.targets;
  scrubReasons(tx, reasons);
  tx.writes.push(
    tx.sql(
      `DELETE FROM records WHERE
  (kind IN ('entry','trash') AND id IN (SELECT value FROM json_each(?))) OR
  (kind='edition' AND json_extract(data,'$.source') IN (SELECT value FROM json_each(?))) OR
  (kind IN ('reaction','alert') AND json_extract(data,'$.entry') IN (SELECT value FROM json_each(?)))`,
      targets,
      targets,
      targets,
    ),
  );
}

export async function erase(env: Env, token: string, input: Permanent) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(input.confirm, "请确认永久删除。", 400);
    const { entry, post, manages, moderation } = await authorize(tx, me, input);
    const row = await tx.get("trash", input.id);
    requireThat(
      input.fromTrash === !!row && (!row || (row.expires > tx.now && canUndo(row, me, manages))),
    );
    if (row) checkRemoval(row, input.removal);
    const whole = input.kind === "post";
    requireThat(whole || !post.trashed);
    if (whole && !manages) {
      const moderated = await tx
        .sql(
          "SELECT 1 FROM current WHERE kind='trash' AND json_extract(data,'$.post')=? AND json_extract(data,'$.steward') AND json_extract(data,'$.expires')>? LIMIT 1",
          post.id,
          tx.now,
        )
        .first();
      requireThat(!moderated, "有回复已由空间负责人移除，请联系空间负责人。", 403);
    }
    if (input.fromTrash) requireThat(!post.locked || manages);
    const targets = whole
      ? (
          await tx
            .sql(
              "SELECT id FROM current WHERE kind='entry' AND json_extract(data,'$.post')=?",
              post.id,
            )
            .all<{ id: string }>()
        ).results.map((r) => r.id)
      : [input.id];
    const plan: Erasure = {
      kind: "erase",
      subject: input.id,
      space: post.space,
      targets,
      whole,
      post: post.id,
    };
    tx.effects.push(plan);
    await scrub(tx, plan);
    if (whole && post.pinned) tx.audit(me.id, "unpin", post.id, post.space);
    if (moderation) {
      tx.audit(me.id, "purge", input.id, post.space);
      notify(
        tx,
        "purge",
        me.id,
        post.space,
        input.id,
        await affectedAuthors(tx, post, entry, whole, true),
      );
    }
  });
}

export async function expireTrash(env: Env, time: number, offline = false) {
  return transact(
    env,
    async (tx) => {
      const due = await tx.list(
        "trash",
        "json_extract(data,'$.expires')<=? ORDER BY since LIMIT 20",
        time,
      );
      for (const row of due) {
        const whole = row.kind === "post";
        const targets = whole
          ? (
              await tx
                .sql(
                  "SELECT id FROM current WHERE kind='entry' AND json_extract(data,'$.post')=?",
                  row.post,
                )
                .all<{ id: string }>()
            ).results.map((r) => r.id)
          : [row.id];
        const plan: Erasure = {
          kind: "erase",
          subject: row.id,
          space: row.space,
          targets,
          whole,
          post: row.post,
        };
        tx.effects.push(plan);
        await scrub(tx, plan);
      }
      const items = await tx.list(
        "recycled",
        "json_extract(data,'$.expires')<=? ORDER BY since LIMIT 20",
        time,
      );
      for (const item of items) {
        const root = await tx.get("item", item.id);
        if (root) removeTree(tx, root, await descendants(tx, root));
      }
      return due.length + items.length;
    },
    offline,
  );
}

async function descendants(tx: Change, root: DriveItem) {
  const rows = await tx.list(
    "item",
    `id IN (
  WITH RECURSIVE tree(id) AS (
   SELECT ?
   UNION SELECT r.id FROM current r JOIN tree ON json_extract(r.data,'$.parent')=tree.id
    WHERE r.kind='item'
  ) SELECT id FROM tree)`,
    root.id,
  );
  requireThat(rows.every((item) => item.space === root.space));
  return rows;
}

async function treeAuthority(tx: Change, me: Member, root: DriveItem) {
  const space = await access(tx, me, root.space);
  writable(space);
  const governs = steward(space, me);
  const tree = await descendants(tx, root);
  const moderation = tree.some((item) => item.creator !== me.id);
  if (!governs) {
    const priority = await tx.list(
      "recycled",
      "id IN (SELECT value FROM json_each(?)) AND json_extract(data,'$.steward')",
      JSON.stringify(tree.map((item) => item.id)),
    );
    requireThat(
      !moderation && !priority.length,
      "包含其他成员的内容或由空间负责人移除的项目，请联系空间负责人。",
      403,
    );
  }
  return { tree, moderation, governs };
}

export async function trashItem(
  env: Env,
  token: string,
  input: { id: string; version: number; reason?: string },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const root = await tx.get("item", input.id);
    requireThat(root && !root.removed && root.version === input.version);
    const { tree, moderation } = await treeAuthority(tx, me, root);
    const live = tree.filter((item) => !item.removed);
    const removal = opaque();
    tx.put("recycled", {
      removal,
      id: root.id,
      kind: root.kind,
      parent: root.parent,
      space: root.space,
      actor: me.id,
      steward: moderation,
      at: tx.now,
      expires: tx.now + 30 * day,
    });
    for (const item of live)
      tx.put("item", { ...item, removed: root.id, version: item.version + 1 });
    if (moderation) {
      notify(
        tx,
        "trash",
        me.id,
        root.space,
        root.id,
        live.map((item) => item.creator),
        input.reason?.trim(),
      );
      tx.audit(me.id, "trash", root.id, root.space);
    }
    return { removal };
  });
}

async function restoreDrive(tx: Change, me: Member, id: string, removal: string) {
  const row = await tx.get("recycled", id);
  const root = await tx.get("item", id);
  requireThat(row && row.expires > tx.now && root?.removed === id);
  const { tree, governs } = await treeAuthority(tx, me, root);
  requireThat(canUndo(row, me, governs));
  checkRemoval(row, removal);
  if (root.parent)
    requireThat(!(await tx.get("item", root.parent))?.removed, "请先恢复上级文件夹。", 409);
  await ancestors(tx, root);
  await uniqueName(tx, root);
  for (const item of tree) {
    if (item.removed === id)
      tx.put("item", { ...item, removed: undefined, version: item.version + 1 });
  }
  tx.remove("recycled", id);
  if (row.steward || row.actor !== me.id) tx.audit(me.id, "restore", id, root.space);
}

interface EraseItem {
  removal?: string;
  id: string;
  version?: number;
  fromTrash: boolean;
  confirm: boolean;
}
export function scrubItems(tx: Change, targets: string[]) {
  redact(tx, targets);
  tx.writes.push(
    tx.sql(
      "UPDATE records SET data=json_object('id',id,'state','REDACTED') WHERE kind='copy' AND json_extract(data,'$.file') IN (SELECT value FROM json_each(?))",
      JSON.stringify(targets),
    ),
  );
  scrubReasons(tx, targets);
  tx.writes.push(
    tx.sql(
      "DELETE FROM records WHERE kind IN ('item','recycled') AND id IN (SELECT value FROM json_each(?))",
      JSON.stringify(targets),
    ),
  );
}

function removeTree(tx: Change, root: DriveItem, tree: DriveItem[]) {
  const targets = tree.map((node) => node.id);
  tx.effects.push({ kind: "erase-items", subject: root.id, space: root.space, targets });
  scrubItems(tx, targets);
}

export async function eraseItem(env: Env, token: string, input: EraseItem) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const root = await tx.get("item", input.id);
    requireThat(root && input.confirm);
    const { tree, moderation, governs } = await treeAuthority(tx, me, root);
    if (input.fromTrash) {
      const row = await tx.get("recycled", root.id);
      requireThat(
        root.removed === root.id && row && row.expires > tx.now && canUndo(row, me, governs),
      );
      checkRemoval(row, input.removal);
    } else requireThat(!root.removed && root.version === input.version);
    removeTree(tx, root, tree);
    if (moderation) {
      notify(
        tx,
        "purge",
        me.id,
        root.space,
        root.id,
        tree.map((node) => node.creator),
      );
      tx.audit(me.id, "purge", root.id, root.space);
    }
  });
}
