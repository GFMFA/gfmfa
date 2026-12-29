import type { Env } from "../cloudflare.config.ts";
import {
  actorStmt,
  type Change,
  parseRow,
  parseRows,
  Refusal,
  readBatch,
  readConsistent,
  requireActor,
  requireThat,
  tagRevision,
} from "./database.ts";
import type { DriveItem, Member, Post, Space } from "./records.ts";
import { access, canRead, memberTx, spaceTx, summary, writable } from "./scope.ts";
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

const ANCESTORS_SQL = `WITH RECURSIVE trail(id,data) AS (
   SELECT id,data FROM current WHERE kind='item' AND id=?
   UNION
   SELECT i.id,i.data FROM trail JOIN current i ON i.kind='item' AND i.id=json_extract(trail.data,'$.parent')
 ) SELECT data FROM trail`;

function buildPath(rows: { data: string }[], space: string, parent?: string) {
  if (!parent) return [];
  const items = new Map(
    rows.map((row) => {
      const node: DriveItem = JSON.parse(row.data);
      return [node.id, node];
    }),
  );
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
  const { results } = await tx.sql(ANCESTORS_SQL, parent).all<{ data: string }>();
  return buildPath(results, space, parent);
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
      `SELECT item_name AS name FROM current WHERE kind='item'
  AND space=? AND coalesce(parent,'')=?
  AND removed IS NULL AND id<>?`,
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
  return spaceTx(env, token, input.space, { write: true }, async (tx, me) => {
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
    tx.put("item", item);
    return item;
  });
}

export async function organize(env: Env, token: string, input: Move) {
  return memberTx(env, token, async (tx, me) => {
    const item = await tx.get("item", input.id);
    requireThat(item && !item.removed);
    writable(await access(tx, me, item.space));
    requireThat(input.version === item.version, "项目已更新，请刷新后再试。", 409);
    const to = { space: item.space, parent: input.parent, name: input.name };
    const path = await ancestors(tx, to);
    requireThat(!path.some((node) => node.id === item.id), "不能移到自身或子文件夹。", 409);
    const changed = {
      ...item,
      parent: input.parent,
      name: await uniqueName(tx, to, item.id),
      version: item.version + 1,
    };
    tx.put("item", changed);
    return changed;
  });
}

const CHILDREN_SQL = `SELECT data FROM current WHERE kind='item'
  AND space=? AND coalesce(parent,'')=? AND removed IS NULL
  ORDER BY sub_kind DESC, item_name, id`;

export async function drive(env: Env, token: string, input: Path & { item?: string }) {
  const itemId = input.item;
  if (!itemId) {
    const { results, revision } = await readBatch(env, (db, now) => [
      actorStmt(db, token, now),
      db.prepare("SELECT data FROM current WHERE kind='space' AND id=?").bind(input.space),
      ...(input.parent ? [db.prepare(ANCESTORS_SQL).bind(input.parent)] : []),
      db.prepare(CHILDREN_SQL).bind(input.space, input.parent ?? ""),
    ]);
    const me = requireActor(results[0] as D1Result<{ data: string }>);
    const space = parseRow<Space>(results[1] as D1Result<{ data: string }>);
    requireThat(space && canRead(space, me));
    const path = input.parent
      ? buildPath(results[2].results as { data: string }[], input.space, input.parent)
      : [];
    const items = parseRows<DriveItem>(results[input.parent ? 3 : 2] as D1Result<{ data: string }>);
    return tagRevision({ path, items }, revision);
  }
  return readConsistent(env, async (r) => {
    const [actorRes, spaceRes, itemRes] = await r.batch([
      r.actor(token),
      r.getStmt("space", input.space),
      r.getStmt("item", itemId),
    ]);
    const me = requireActor(actorRes as D1Result<{ data: string }>);
    const space = parseRow<Space>(spaceRes as D1Result<{ data: string }>);
    requireThat(space && canRead(space, me));
    const item = parseRow<DriveItem>(itemRes as D1Result<{ data: string }>);
    requireThat(item && item.kind === "file" && item.space === input.space && !item.removed);
    const parent = item.parent;
    const wave2 = await r.batch(
      [
        ...(parent ? [r.sql(ANCESTORS_SQL, parent)] : []),
        r.sql(CHILDREN_SQL, input.space, parent ?? ""),
      ],
      { verify: true },
    );
    const path = parent
      ? buildPath(wave2[0].results as { data: string }[], input.space, parent)
      : [];
    const items = parseRows<DriveItem>(wave2[parent ? 1 : 0] as D1Result<{ data: string }>);
    return tagRevision({ path, items }, r.revision);
  });
}

export async function resolveItems(
  tx: Change,
  member: Member,
  ids: string[],
  visibleSpaces?: string[],
) {
  if (!ids.length) return {} as Record<string, DriveItem>;
  const spaces =
    visibleSpaces ??
    (await tx.list("space")).filter((space) => canRead(space, member)).map((room) => room.id);
  const links = await tx.list(
    "item",
    `id IN (SELECT value FROM json_each(?))
   AND space IN (SELECT value FROM json_each(?))
   AND removed IS NULL`,
    JSON.stringify([...new Set(ids)]),
    JSON.stringify(spaces),
  );
  return Object.fromEntries(links.map((item) => [item.id, item]));
}

interface LinkQuery {
  ids: string[];
  destination?: { member: string; space: string; accessSince: number; post?: string };
}

export async function links(env: Env, token: string, { ids, destination }: LinkQuery) {
  const unique = [...new Set(ids)];
  const { results } = await readBatch(env, (db, now) => {
    const stmts: D1PreparedStatement[] = [
      actorStmt(db, token, now),
      db.prepare("SELECT data FROM current WHERE kind='space'"),
    ];
    if (destination?.post)
      stmts.push(
        db.prepare("SELECT data FROM current WHERE kind='post' AND id=?").bind(destination.post),
      );
    if (unique.length)
      stmts.push(
        db
          .prepare(
            "SELECT data FROM current WHERE kind='item' AND removed IS NULL AND id IN (SELECT value FROM json_each(?))",
          )
          .bind(JSON.stringify(unique)),
      );
    return stmts;
  });
  const me = requireActor(results[0] as D1Result<{ data: string }>);
  const allSpaces = parseRows<Space>(results[1] as D1Result<{ data: string }>);
  const readable = new Map(allSpaces.filter((s) => canRead(s, me)).map((s) => [s.id, s]));
  let idx = 2;
  if (destination) {
    const space = readable.get(destination.space);
    requireThat(
      space &&
        me.id === destination.member &&
        summary(space, me).accessSince === destination.accessSince,
    );
    if (destination.post) {
      const post = parseRow<Post>(results[idx++] as D1Result<{ data: string }>);
      requireThat(post && post.space === space.id && !post.trashed);
    }
  }
  if (!unique.length) return {} as Record<string, DriveItem>;
  const items = parseRows<DriveItem>(results[idx] as D1Result<{ data: string }>);
  return Object.fromEntries(items.filter((i) => readable.has(i.space)).map((i) => [i.id, i]));
}
