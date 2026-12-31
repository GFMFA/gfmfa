import type { Env } from "../cloudflare.config.ts";
import type { Reference } from "./content.ts";
import {
  type Change,
  type DriveItemRow,
  Refusal,
  readConsistent,
  requireThat,
  tagRead,
  toDriveItem,
} from "./database.ts";
import type { DriveItem, Member } from "./records.ts";
import {
  access,
  guardSpaceDrive,
  memberTx,
  readAccess,
  readSpace,
  singleSpaceStmts,
  spaceListStmts,
  spaceTx,
  summary,
  touchSpaceDrive,
  writable,
} from "./scope.ts";
import { opaque } from "./secrets.ts";

export interface FolderInput {
  space: string;
  parent?: string;
  name: string;
}
export interface Move {
  id: string;
  version: number;
  parent?: string;
  name: string;
}
export interface Path {
  space: string;
  parent?: string;
}

export const ITEM_COLS =
  "id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version";

const ANCESTORS_SQL = `WITH RECURSIVE trail(id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version) AS (
  SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?
  UNION
  SELECT i.id, i.space_id, i.parent_id, i.kind, i.name, i.handle_id, i.bytes, i.mime, i.creator_id, i.created_at, i.removed_root_id, i.version
  FROM trail JOIN drive_items i ON i.id = trail.parent_id
) SELECT ${ITEM_COLS} FROM trail`;

export const CHILDREN_SQL = `SELECT ${ITEM_COLS} FROM drive_items
WHERE space_id = ? AND coalesce(parent_id, '') = ? AND removed_root_id IS NULL
ORDER BY kind DESC, name, id`;

function buildPath(rows: DriveItemRow[], space: string, parent?: string) {
  if (!parent) return [];
  const items = new Map(rows.map((row) => [row.id, toDriveItem(row)]));
  const path = [];
  let id: string | undefined = parent;
  while (id) {
    const item = items.get(id);
    requireThat(item?.space === space && item.kind === "folder" && !item.removed);
    path.push({ id: item.id, name: item.name });
    items.delete(id);
    id = item.parent;
  }
  return path.reverse();
}

export async function ancestors(tx: Change, { parent, space }: Path) {
  if (!parent) return [];
  const { results } = await tx.sql(ANCESTORS_SQL, parent).all<DriveItemRow>();
  const path = buildPath(results, space, parent);
  for (const node of path) {
    tx.guard(
      "SELECT 1 FROM drive_items WHERE id = ? AND space_id = ? AND kind = 'folder' AND removed_root_id IS NULL",
      node.id,
      space,
    );
  }
  return path;
}

export function validName(value: string) {
  const name = value.trim();
  requireThat(
    name && name !== "." && name !== ".." && name.length <= 240 && !/[\\/\p{Cc}]/u.test(name),
    "请使用 1 到 240 个字符的名称，不能包含斜杠或控制字符。",
    400,
  );
  return name;
}

export async function uniqueName(tx: Change, destination: FolderInput, except = "") {
  const { space, parent } = destination;
  const name = validName(destination.name);
  const { results } = await tx
    .sql(
      `SELECT name FROM drive_items
       WHERE space_id = ? AND coalesce(parent_id, '') = ? AND removed_root_id IS NULL AND id <> ?`,
      space,
      parent ?? "",
      except,
    )
    .all<{ name: string }>();
  const existing = new Set(results.map((r) => r.name));
  if (!existing.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot) : "";
  const base = dot > 0 ? name.slice(0, dot) : name;
  let n = 2;
  let suggestion: string;
  do {
    suggestion = `${base}（${n++}）${ext}`;
  } while (existing.has(suggestion));
  throw new Refusal(`已有同名文件或文件夹，可改为“${suggestion}”。`, 409, suggestion);
}

export async function folder(env: Env, token: string, input: FolderInput) {
  return spaceTx(env, token, input.space, { write: true }, async (tx, me, space) => {
    guardSpaceDrive(tx, space);
    await ancestors(tx, input);
    const item: DriveItem = {
      id: opaque(),
      kind: "folder",
      name: await uniqueName(tx, input),
      space: input.space,
      parent: input.parent,
      creator: me.id,
      created: tx.now,
      version: 1,
    };
    tx.writes.push(
      tx.sql(
        `INSERT INTO drive_items(id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version)
         VALUES (?, ?, ?, 'folder', ?, NULL, NULL, NULL, ?, ?, NULL, 1)`,
        item.id,
        item.space,
        item.parent ?? null,
        item.name,
        item.creator,
        item.created,
      ),
    );
    touchSpaceDrive(tx, space.id);
    return item;
  });
}

export async function organize(env: Env, token: string, input: Move) {
  return memberTx(env, token, async (tx, me) => {
    const row = await tx
      .sql(`SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?`, input.id)
      .first<DriveItemRow>();
    const item = row ? toDriveItem(row) : undefined;
    requireThat(item && !item.removed);
    const space = await access(tx, me, item.space);
    writable(space);
    guardSpaceDrive(tx, space);
    requireThat(input.version === item.version, "项目已更新，请刷新后再试。", 409);
    tx.guard(
      "SELECT 1 FROM drive_items WHERE id = ? AND version = ? AND removed_root_id IS NULL",
      item.id,
      item.version,
    );
    const to = { space: item.space, parent: input.parent, name: input.name };
    const path = await ancestors(tx, to);
    requireThat(!path.some((node) => node.id === item.id), "不能移到自身或子文件夹。", 409);
    const changed: DriveItem = {
      ...item,
      parent: input.parent,
      name: await uniqueName(tx, to, item.id),
      version: item.version + 1,
    };
    tx.writes.push(
      tx.sql(
        "UPDATE drive_items SET parent_id = ?, name = ?, version = version + 1 WHERE id = ?",
        changed.parent ?? null,
        changed.name,
        changed.id,
      ),
    );
    touchSpaceDrive(tx, space.id);
    return changed;
  });
}

export async function drive(env: Env, token: string, input: Path & { item?: string }) {
  return readConsistent(env, async (r) => {
    const itemId = input.item;
    let parent = input.parent;
    let listing: D1Result[];
    if (!itemId) {
      const wave = await r.batch([
        r.actor(token),
        ...singleSpaceStmts(r, input.space),
        ...(parent ? [r.sql(ANCESTORS_SQL, parent)] : []),
        r.sql(CHILDREN_SQL, input.space, parent ?? ""),
      ]);
      readSpace(r, wave[0], [wave[1], wave[2], wave[3], wave[4]]);
      listing = wave.slice(5);
    } else {
      const wave = await r.batch([
        r.actor(token),
        ...singleSpaceStmts(r, input.space),
        r.sql(`SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?`, itemId),
      ]);
      readSpace(r, wave[0], [wave[1], wave[2], wave[3], wave[4]]);
      const itemRow = wave[5].results[0] as DriveItemRow | undefined;
      const item = itemRow ? toDriveItem(itemRow) : undefined;
      requireThat(item && item.kind === "file" && item.space === input.space && !item.removed);
      parent = item.parent;
      listing = await r.batch(
        [
          ...(parent ? [r.sql(ANCESTORS_SQL, parent)] : []),
          r.sql(CHILDREN_SQL, input.space, parent ?? ""),
        ],
        { verify: true },
      );
    }
    const path = parent ? buildPath(listing[0].results as DriveItemRow[], input.space, parent) : [];
    const items = (listing[parent ? 1 : 0].results as DriveItemRow[]).map(toDriveItem);
    return tagRead({ path, items }, r.revision, r.token);
  });
}

// Start with the requested links so each can use an indexed lookup, including repeated targets.
const READABLE_REFERENCES = `SELECT count(*)
  FROM json_each(?) AS link
  CROSS JOIN drive_items i ON i.id = json_extract(link.value, '$.target')
  JOIN spaces s ON s.id = i.space_id
  LEFT JOIN space_members m ON m.space_id = s.id AND m.member_id = ?
  WHERE i.removed_root_id IS NULL AND i.kind = json_extract(link.value, '$.kind')
    AND (s.is_private = 0 OR m.member_id IS NOT NULL)
  HAVING count(*) = ?`;

export async function checkReferences(tx: Change, member: Member, targets: Reference["data"][]) {
  if (!targets.length) return;
  const args = [JSON.stringify(targets), member.id, targets.length];
  const [watermark, readable] = await tx.batch([
    // A linked Entry must still advance past every Space, including hidden ones.
    tx.sql("SELECT max(updated_at) AS mark FROM spaces"),
    tx.sql(READABLE_REFERENCES, ...args),
  ]);
  tx.advance((watermark.results[0] as { mark: number | null }).mark);
  requireThat(member.active && readable.results.length);
  tx.guard(READABLE_REFERENCES, ...args);
}

interface LinkQuery {
  ids: string[];
  destination?: { member: string; space: string; accessSince: number; post?: string };
}

export async function links(env: Env, token: string, { ids, destination }: LinkQuery) {
  const unique = [...new Set(ids)];
  return readConsistent(env, async (r) => {
    const stmts: D1PreparedStatement[] = [r.actor(token), ...spaceListStmts(r, token)];
    if (destination?.post) {
      stmts.push(r.sql("SELECT id, space_id, trashed FROM posts WHERE id = ?", destination.post));
    }
    if (unique.length) {
      stmts.push(
        r.sql(
          `SELECT ${ITEM_COLS} FROM drive_items WHERE removed_root_id IS NULL AND id IN (SELECT value FROM json_each(?))`,
          JSON.stringify(unique),
        ),
      );
    }
    const results = await r.batch(stmts);
    const { me, visible } = readAccess(r, results[0], [
      results[1],
      results[2],
      results[3],
      results[4],
    ]);
    const readable = new Map(visible.map((s) => [s.id, s]));
    let idx = 5;
    if (destination) {
      const space = readable.get(destination.space);
      requireThat(
        space &&
          me.id === destination.member &&
          summary(space, me).accessSince === destination.accessSince,
      );
      if (destination.post) {
        const post = results[idx++].results[0] as
          | { id: string; space_id: string; trashed: number }
          | undefined;
        requireThat(post && post.space_id === space.id && !post.trashed);
      }
    }
    if (!unique.length) return {} as Record<string, DriveItem>;
    const items = (results[idx].results as DriveItemRow[]).map(toDriveItem);
    return Object.fromEntries(items.filter((i) => readable.has(i.space)).map((i) => [i.id, i]));
  });
}
