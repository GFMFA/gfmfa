import type { Env } from "../cloudflare.config.ts";
import {
  type Change,
  parseRow,
  parseRows,
  Refusal,
  readConsistent,
  requireThat,
  tagRevision,
} from "./database.ts";
import type { DriveItem, Member, Post } from "./records.ts";
import {
  access,
  memberTx,
  readAccess,
  readableSpaces,
  readSpace,
  spaceTx,
  summary,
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
  return readConsistent(env, async (r) => {
    const itemId = input.item;
    let parent = input.parent;
    let listing: D1Result[];
    if (!itemId) {
      const wave = await r.batch([
        r.actor(token),
        r.getStmt("space", input.space),
        ...(parent ? [r.sql(ANCESTORS_SQL, parent)] : []),
        r.sql(CHILDREN_SQL, input.space, parent ?? ""),
      ]);
      readSpace(wave[0], wave[1]);
      listing = wave.slice(2);
    } else {
      const [actorRes, spaceRes, itemRes] = await r.batch([
        r.actor(token),
        r.getStmt("space", input.space),
        r.getStmt("item", itemId),
      ]);
      readSpace(actorRes, spaceRes);
      const item = parseRow<DriveItem>(itemRes);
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
    const path = parent
      ? buildPath(listing[0].results as { data: string }[], input.space, parent)
      : [];
    const items = parseRows<DriveItem>(listing[parent ? 1 : 0]);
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
  const spaces = visibleSpaces ?? (await readableSpaces(tx, member));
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
  return readConsistent(env, async (r) => {
    const stmts: D1PreparedStatement[] = [r.actor(token), r.listStmt("space")];
    if (destination?.post) stmts.push(r.getStmt("post", destination.post));
    if (unique.length) stmts.push(r.inStmt("item", unique, "removed IS NULL"));
    const results = await r.batch(stmts);
    const { me, visible } = readAccess(results[0], results[1]);
    const readable = new Map(visible.map((s) => [s.id, s]));
    let idx = 2;
    if (destination) {
      const space = readable.get(destination.space);
      requireThat(
        space &&
          me.id === destination.member &&
          summary(space, me).accessSince === destination.accessSince,
      );
      if (destination.post) {
        const post = parseRow<Post>(results[idx++]);
        requireThat(post && post.space === space.id && !post.trashed);
      }
    }
    if (!unique.length) return {} as Record<string, DriveItem>;
    const items = parseRows<DriveItem>(results[idx]);
    return Object.fromEntries(items.filter((i) => readable.has(i.space)).map((i) => [i.id, i]));
  });
}
