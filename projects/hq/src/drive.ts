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
  readDriveBatch,
  spaceListStmts,
  spaceTx,
  touchSpaceDrive,
  visibleSince,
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

const LIVE_CHILDREN = `SELECT ${ITEM_COLS} FROM drive_items
WHERE space_id = ? AND coalesce(parent_id, '') = ? AND removed_root_id IS NULL`;
export const CHILDREN_SQL = `${LIVE_CHILDREN} ORDER BY kind DESC, name, id`;
const FOLDERS_SQL = `${LIVE_CHILDREN} AND kind = 'folder' ORDER BY name, id`;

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
  // 10,000 UUID pairs serialize to under 1 MB, below D1's 2 MB string limit.
  const perGuard = 10_000;
  for (let offset = 0; offset < results.length; offset += perGuard) {
    const group = results.slice(offset, offset + perGuard);
    // CROSS JOIN keeps the path first. Otherwise SQLite can scan the entire Space before ANALYZE.
    tx.guard(
      `SELECT count(*) FROM json_each(?) AS expected
       CROSS JOIN drive_items AS item ON item.id = json_extract(expected.value, '$.id')
       WHERE item.parent_id IS json_extract(expected.value, '$.parent_id')
         AND item.space_id = ? AND item.kind = 'folder' AND item.removed_root_id IS NULL
       HAVING count(*) = ?`,
      JSON.stringify(group.map(({ id, parent_id }) => ({ id, parent_id }))),
      space,
      group.length,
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
  const dot = name.lastIndexOf(".");
  const prefix = `${dot > 0 ? name.slice(0, dot) : name}（`;
  const suffix = `）${dot > 0 ? name.slice(dot) : ""}`;
  // Only occupied names advance the counter. Its maximum is the first gap, without a sort.
  const next = await tx
    .sql(
      `WITH RECURSIVE candidates(n) AS (
         VALUES (1)
         UNION ALL
         SELECT n + 1 FROM candidates WHERE EXISTS (
           SELECT 1 FROM drive_items
           WHERE space_id = ? AND coalesce(parent_id, '') = ? AND removed_root_id IS NULL AND id <> ?
             AND name = CASE n WHEN 1 THEN ? ELSE ? || n || ? END
         )
       ) SELECT max(n) AS available FROM candidates HAVING max(n) > 1`,
      space,
      parent ?? "",
      except,
      name,
      prefix,
      suffix,
    )
    .first<number>("available");
  if (next === null) return name;
  const suggestion = `${prefix}${next}${suffix}`;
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

export async function drive(
  env: Env,
  token: string,
  input: Path & { item?: string; foldersOnly?: true },
) {
  return readConsistent(env, async (r) => {
    const itemId = input.item;
    const children = input.foldersOnly ? FOLDERS_SQL : CHILDREN_SQL;
    let parent = input.parent;
    let listing: D1Result[];
    if (!itemId) {
      listing = await readDriveBatch(r, token, input.space, [
        ...(parent ? [r.sql(ANCESTORS_SQL, parent)] : []),
        r.sql(children, input.space, parent ?? ""),
      ]);
    } else {
      const [result] = await readDriveBatch(r, token, input.space, [
        r.sql(`SELECT ${ITEM_COLS} FROM drive_items WHERE id = ?`, itemId),
      ]);
      const itemRow = result.results[0] as DriveItemRow | undefined;
      const item = itemRow ? toDriveItem(itemRow) : undefined;
      requireThat(item && item.kind === "file" && item.space === input.space && !item.removed);
      parent = item.parent;
      listing = await r.batch(
        [
          ...(parent ? [r.sql(ANCESTORS_SQL, parent)] : []),
          r.sql(children, input.space, parent ?? ""),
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
          visibleSince(space, me) === destination.accessSince,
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
