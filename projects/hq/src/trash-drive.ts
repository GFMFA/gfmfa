import type { Env } from "../cloudflare.config.ts";
import { type Change, type DriveItemRow, requireThat, toDriveItem } from "./database.ts";
import { ancestors, ITEM_COLS, uniqueName } from "./drive.ts";
import { redact } from "./handles.ts";
import type { DriveItem, Member, Recycled, Removal, Space } from "./records.ts";
import {
  access,
  guardSpaceDrive,
  loadSpace,
  memberTx,
  steward,
  touchSpaceDrive,
  writable,
} from "./scope.ts";
import { opaque } from "./secrets.ts";

export const DAY_MS = 86400000;

export const TRASH_ITEM_COLS =
  "id, removal_id, kind, parent_id, space_id, actor_id, steward, trashed_at, expires_at";

export interface TrashItemRow {
  id: string;
  removal_id: string;
  kind: "file" | "folder";
  parent_id: string | null;
  space_id: string;
  actor_id: string;
  steward: number;
  trashed_at: number;
  expires_at: number;
}

export function toRecycled(row: TrashItemRow): Recycled {
  return {
    id: row.id,
    removal: row.removal_id,
    kind: row.kind,
    parent: row.parent_id ?? undefined,
    space: row.space_id,
    actor: row.actor_id,
    steward: Boolean(row.steward),
    at: row.trashed_at,
    expires: row.expires_at,
  };
}

export function canUndo(row: Pick<Removal, "actor" | "steward">, me: Member, manages: boolean) {
  return manages || (!row.steward && row.actor === me.id);
}

export function checkRemoval(row: Pick<Removal, "removal">, removal?: string) {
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
    if (recipient !== by) {
      tx.writes.push(
        tx.sql(
          "INSERT INTO notices(id, recipient_id, kind, space_id, target_id, reason, mark, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          opaque(),
          recipient,
          kind,
          space,
          id,
          reason ?? null,
          tx.mark,
          tx.now,
        ),
      );
    }
  }
}

export function scrubReasons(tx: Change, targets: string[]) {
  if (!targets.length) return;
  tx.writes.push(
    tx.sql(
      "UPDATE notices SET reason = NULL WHERE target_id IN (SELECT value FROM json_each(?))",
      JSON.stringify(targets),
    ),
  );
}

async function descendants(tx: Change, root: DriveItem) {
  const { results } = await tx
    .sql(
      `WITH RECURSIVE tree(id) AS (
         SELECT ?
         UNION
         SELECT d.id FROM drive_items d JOIN tree ON d.parent_id = tree.id
       ) SELECT ${ITEM_COLS} FROM drive_items WHERE id IN (SELECT id FROM tree)`,
      root.id,
    )
    .all<DriveItemRow>();
  const rows = results.map(toDriveItem);
  requireThat(rows.every((item) => item.space === root.space));
  return rows;
}

function* itemGroups<T>(items: T[]) {
  // Keep each UUID array below D1's 2 MB string limit without splitting the transaction.
  const groupSize = 25_000;
  for (let start = 0; start < items.length; start += groupSize) {
    yield items.slice(start, start + groupSize);
  }
}

function* itemIdGroups(items: DriveItem[]) {
  for (const group of itemGroups(items)) {
    yield JSON.stringify(group.map((item) => item.id));
  }
}

async function treeAuthority(tx: Change, me: Member, root: DriveItem) {
  const space = await access(tx, me, root.space);
  writable(space);
  guardSpaceDrive(tx, space);
  const governs = steward(space, me);
  const tree = await descendants(tx, root);
  const moderation = tree.some((item) => item.creator !== me.id);
  if (!governs) {
    for (const ids of itemIdGroups(tree)) {
      const priority = await tx
        .sql(
          "SELECT 1 FROM trash_items WHERE id IN (SELECT value FROM json_each(?)) AND steward = 1 LIMIT 1",
          ids,
        )
        .first();
      requireThat(
        !moderation && !priority,
        "包含其他成员的内容或由空间负责人移除的项目，请联系空间负责人。",
        403,
      );
    }
  }
  return { space, tree, moderation, governs };
}

function setTreeRemoval(
  tx: Change,
  root: DriveItem,
  targets: DriveItem[],
  removedRoot: string | null,
) {
  for (const ids of itemIdGroups(targets)) {
    tx.writes.push(
      tx.sql(
        `UPDATE drive_items SET removed_root_id = ?, version = version + 1
         FROM json_each(?) AS targets
         WHERE drive_items.id = targets.value AND space_id = ? AND removed_root_id IS ?`,
        removedRoot,
        ids,
        root.space,
        root.removed ?? null,
      ),
    );
  }
}

export async function trashItem(
  env: Env,
  token: string,
  input: { id: string; version: number; reason?: string },
) {
  return memberTx(env, token, async (tx, me) => {
    const rootRow = await tx
      .sql(`SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?`, input.id)
      .first<DriveItemRow>();
    const root = rootRow ? toDriveItem(rootRow) : undefined;
    requireThat(root && !root.removed && root.version === input.version);
    tx.guard(
      "SELECT 1 FROM drive_items WHERE id = ? AND version = ? AND removed_root_id IS NULL",
      root.id,
      root.version,
    );
    const { space, tree, moderation } = await treeAuthority(tx, me, root);
    const live = tree.filter((item) => !item.removed);
    const removal = opaque();
    tx.writes.push(
      tx.sql(
        `INSERT INTO trash_items(${TRASH_ITEM_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        root.id,
        removal,
        root.kind,
        root.parent ?? null,
        root.space,
        me.id,
        Number(moderation),
        tx.now,
        tx.now + 30 * DAY_MS,
      ),
    );
    setTreeRemoval(tx, root, live, root.id);
    touchSpaceDrive(tx, space.id);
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

export async function restoreDrive(tx: Change, me: Member, id: string, removal: string) {
  const raw = await tx
    .sql(`SELECT ${TRASH_ITEM_COLS} FROM trash_items WHERE id = ?`, id)
    .first<TrashItemRow>();
  const row = raw ? toRecycled(raw) : undefined;
  const rootRow = await tx
    .sql(`SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?`, id)
    .first<DriveItemRow>();
  const root = rootRow ? toDriveItem(rootRow) : undefined;
  requireThat(row && row.expires > tx.now && root?.removed === id);
  const { space, tree, governs } = await treeAuthority(tx, me, root);
  requireThat(canUndo(row, me, governs));
  checkRemoval(row, removal);
  tx.guard("SELECT 1 FROM trash_items WHERE id = ? AND removal_id = ?", id, removal);
  if (root.parent) {
    const parent = await tx
      .sql("SELECT removed_root_id FROM drive_items WHERE id = ?", root.parent)
      .first<{ removed_root_id: string | null }>();
    requireThat(parent && !parent.removed_root_id, "请先恢复上级文件夹。", 409);
  }
  await ancestors(tx, root);
  await uniqueName(tx, root);
  setTreeRemoval(
    tx,
    root,
    tree.filter((item) => item.removed === id),
    null,
  );
  tx.writes.push(tx.sql("DELETE FROM trash_items WHERE id = ?", id));
  touchSpaceDrive(tx, space.id);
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
  const deletions: D1PreparedStatement[] = [];
  for (const group of itemGroups(targets)) {
    const encoded = JSON.stringify(group);
    redact(tx, group);
    tx.writes.push(
      tx.sql(
        "UPDATE copies SET space_id = NULL, file_id = NULL, redacted = 1 WHERE file_id IN (SELECT value FROM json_each(?))",
        encoded,
      ),
    );
    scrubReasons(tx, group);
    deletions.push(
      tx.sql("DELETE FROM drive_items WHERE id IN (SELECT value FROM json_each(?))", encoded),
    );
  }
  // Deleting a parent cascades to descendants that may belong to a later group.
  tx.writes.push(...deletions);
}

function removeTree(tx: Change, tree: DriveItem[]) {
  scrubItems(
    tx,
    tree.map((node) => node.id),
  );
}

export async function expireDriveTrash(tx: Change, time: number) {
  const items = (
    await tx
      .sql(
        "SELECT id, removal_id, space_id FROM trash_items WHERE expires_at <= ? ORDER BY expires_at LIMIT 20",
        time,
      )
      .all<{ id: string; removal_id: string; space_id: string }>()
  ).results;
  const guardedSpaces = new Map<string, Space>();
  for (const item of items) {
    tx.guard(
      "SELECT 1 FROM trash_items WHERE id = ? AND removal_id = ? AND expires_at <= ?",
      item.id,
      item.removal_id,
      time,
    );
    const rootRow = await tx
      .sql(`SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?`, item.id)
      .first<DriveItemRow>();
    if (rootRow) {
      const root = toDriveItem(rootRow);
      let space = guardedSpaces.get(root.space);
      if (!space) {
        space = await loadSpace(tx, root.space);
        if (space) {
          guardSpaceDrive(tx, space);
          guardedSpaces.set(root.space, space);
        }
      }
      removeTree(tx, await descendants(tx, root));
    } else {
      tx.writes.push(tx.sql("DELETE FROM trash_items WHERE id = ?", item.id));
    }
  }
  for (const space of guardedSpaces.values()) touchSpaceDrive(tx, space.id);
  return items.length;
}

export async function eraseItem(env: Env, token: string, input: EraseItem) {
  return memberTx(env, token, async (tx, me) => {
    const rootRow = await tx
      .sql(`SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?`, input.id)
      .first<DriveItemRow>();
    const root = rootRow ? toDriveItem(rootRow) : undefined;
    requireThat(root && input.confirm);
    const { space, tree, moderation, governs } = await treeAuthority(tx, me, root);
    if (input.fromTrash) {
      const raw = await tx
        .sql(`SELECT ${TRASH_ITEM_COLS} FROM trash_items WHERE id = ?`, root.id)
        .first<TrashItemRow>();
      const row = raw ? toRecycled(raw) : undefined;
      requireThat(
        root.removed === root.id && row && row.expires > tx.now && canUndo(row, me, governs),
      );
      checkRemoval(row, input.removal);
      tx.guard("SELECT 1 FROM trash_items WHERE id = ? AND removal_id = ?", root.id, row.removal);
    } else {
      requireThat(!root.removed && root.version === input.version);
      tx.guard(
        "SELECT 1 FROM drive_items WHERE id = ? AND version = ? AND removed_root_id IS NULL",
        root.id,
        root.version,
      );
    }
    removeTree(tx, tree);
    touchSpaceDrive(tx, space.id);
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
