import { type Change, type DriveItemRow, requireThat, toDriveItem } from "./database.ts";
import { attachment as isAttachment } from "./projections.ts";
import type { Entry, Handle, Member } from "./records.ts";
import { access, loadMember } from "./scope.ts";

export interface HandleRow {
  id: string;
  physical_id: string;
  bytes: number;
  name: string;
  mime: string;
  kind: Handle["kind"];
  owner_id: string;
  space_id: string;
  post_id: string | null;
  expires_at: number | null;
}

export const HANDLE_COLS =
  "id, physical_id, bytes, name, mime, kind, owner_id, space_id, post_id, expires_at";

export function toHandle(row: HandleRow): Handle {
  return {
    id: row.id,
    physical: row.physical_id,
    bytes: row.bytes,
    name: row.name,
    mime: row.mime,
    kind: row.kind,
    owner: row.owner_id,
    space: row.space_id,
    post: row.post_id ?? undefined,
    expires: row.expires_at ?? undefined,
  };
}

export async function loadHandle(tx: Change, id: string): Promise<Handle | undefined> {
  const row = await tx
    .sql(`SELECT ${HANDLE_COLS} FROM handles WHERE id = ?`, id)
    .first<HandleRow>();
  return row ? toHandle(row) : undefined;
}

export async function resolveHandle(tx: Change, me: Member, id: string) {
  const handle = await loadHandle(tx, id);
  requireThat(handle);
  await access(tx, me, handle.space);
  tx.guard(
    `SELECT 1 FROM handles h JOIN physical_objects p ON p.id = h.physical_id
     WHERE h.id = ? AND h.physical_id = ? AND h.owner_id = ? AND h.kind = ? AND p.state = 'live'`,
    handle.id,
    handle.physical,
    handle.owner,
    handle.kind,
  );
  if (handle.kind === "avatar") {
    const profile = await loadMember(tx, handle.owner);
    requireThat(profile?.active && profile.avatar === id);
    tx.guard(
      "SELECT 1 FROM members WHERE id = ? AND active = 1 AND avatar_handle_id = ?",
      handle.owner,
      id,
    );
    return handle;
  }
  if (handle.kind === "attachment") {
    const row = await tx
      .sql(
        `SELECT e.trashed AS entry_trashed, p.trashed AS post_trashed
         FROM entries e JOIN posts p ON p.id = e.post_id
         WHERE e.id = ?`,
        handle.owner,
      )
      .first<{ entry_trashed: number; post_trashed: number }>();
    requireThat(row && !row.entry_trashed && !row.post_trashed);
    tx.guard(
      `SELECT 1 FROM entries e JOIN posts p ON p.id = e.post_id
       WHERE e.id = ? AND e.trashed = 0 AND p.trashed = 0`,
      handle.owner,
    );
    return handle;
  }
  const itemRow = await tx
    .sql(
      `SELECT id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version
       FROM drive_items WHERE id = ?`,
      handle.owner,
    )
    .first<DriveItemRow>();
  const item = itemRow ? toDriveItem(itemRow) : undefined;
  requireThat(item?.handle === id && !item.removed);
  tx.guard(
    "SELECT 1 FROM drive_items WHERE id = ? AND handle_id = ? AND removed_root_id IS NULL",
    handle.owner,
    id,
  );
  return { ...handle, name: item.name };
}

export function redact(tx: Change, owners: string[]) {
  if (!owners.length) return;
  const targets = JSON.stringify(owners);
  tx.writes.push(
    tx.sql(
      `INSERT OR IGNORE INTO redacted_uploads(upload_id)
       SELECT t.id FROM upload_transfers t
       JOIN handles h ON h.id = t.handle_id
       WHERE h.owner_id IN (SELECT value FROM json_each(?))`,
      targets,
    ),
    tx.sql(
      `DELETE FROM upload_transfers
       WHERE handle_id IN (SELECT id FROM handles WHERE owner_id IN (SELECT value FROM json_each(?)))`,
      targets,
    ),
    tx.sql("DELETE FROM handles WHERE owner_id IN (SELECT value FROM json_each(?))", targets),
  );
}

export const USAGE_SQL = `SELECT coalesce(sum(h.bytes), 0) AS bytes
FROM handles h
LEFT JOIN drive_items i ON h.kind = 'file' AND i.id = h.owner_id
LEFT JOIN trash_items r ON r.id = i.removed_root_id
WHERE h.space_id = ?
  AND h.kind IN ('attachment', 'file')
  AND (r.id IS NULL OR r.expires_at > ?)
  AND NOT EXISTS (
    SELECT 1 FROM trash_posts t
    WHERE t.id IN (h.owner_id, coalesce(h.post_id, '')) AND t.expires_at <= ?
  )`;

export async function claimAttachments(tx: Change, entry: Entry) {
  const ids = entry.blocks.filter(isAttachment).map((block) => block.data.handle);
  if (!ids.length) return;
  const { results } = await tx
    .sql(
      `SELECT ${HANDLE_COLS} FROM handles WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ids),
    )
    .all<HandleRow>();
  const handles = new Map(results.map((row) => [row.id, toHandle(row)]));
  const drafts: string[] = [];
  let firstName: string | undefined;
  for (const id of ids) {
    const handle = handles.get(id);
    requireThat(handle && handle.space === entry.space);
    firstName ??= handle.name;
    if (handle.kind === "attachment" && handle.owner === entry.id) continue;
    requireThat(
      handle.kind === "draft" &&
        handle.owner === entry.author &&
        handle.expires &&
        handle.expires > tx.now,
    );
    requireThat(!handle.post || handle.post === entry.post);
    drafts.push(id);
  }
  if (drafts.length) {
    const targets = JSON.stringify(drafts);
    // Starting from the requested IDs avoids scanning every draft owned by this Member.
    tx.guard(
      `SELECT 1 WHERE (
         SELECT count(*) FROM json_each(?) AS requested
         WHERE EXISTS (
           SELECT 1 FROM handles
           WHERE id = requested.value AND kind = 'draft' AND owner_id = ? AND expires_at > ?
             AND space_id = ? AND (post_id IS NULL OR post_id = '' OR post_id = ?)
         )
       ) = ?`,
      targets,
      entry.author,
      tx.now,
      entry.space,
      entry.post,
      drafts.length,
    );
    tx.writes.push(
      tx.sql(
        `UPDATE handles SET owner_id = ?, kind = 'attachment', post_id = ?, expires_at = NULL
         WHERE id IN (SELECT value FROM json_each(?))`,
        entry.id,
        entry.post,
        targets,
      ),
    );
  }
  return firstName;
}

export type Asset = Pick<Handle, "id" | "name" | "bytes" | "mime">;
