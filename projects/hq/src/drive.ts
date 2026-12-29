import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { type Change, Refusal, requireThat, transact } from "./database.ts";
import type { DriveItem, Member } from "./records.ts";
import { access, canRead, summary, writable } from "./scope.ts";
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

export async function ancestors(tx: Change, { parent, space }: Path) {
  if (!parent) return [];
  const { results } = await tx
    .sql(
      `WITH RECURSIVE trail(id,data) AS (
   SELECT id,data FROM current WHERE kind='item' AND id=?
   UNION
   SELECT i.id,i.data FROM trail JOIN current i ON i.kind='item' AND i.id=json_extract(trail.data,'$.parent')
 ) SELECT data FROM trail`,
      parent,
    )
    .all<{ data: string }>();
  const items = new Map(
    results.map((row) => {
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
      `SELECT json_extract(data,'$.name') AS name FROM current WHERE kind='item'
  AND json_extract(data,'$.space')=? AND coalesce(json_extract(data,'$.parent'),'')=?
  AND json_extract(data,'$.removed') IS NULL AND id<>?`,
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
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    writable(await access(tx, me, input.space));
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
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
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

export async function drive(env: Env, token: string, input: Path & { item?: string }) {
  return transact(env, async (tx) => {
    await access(tx, await actor(tx, token), input.space);
    let parent = input.parent;
    if (input.item) {
      const item = await tx.get("item", input.item);
      requireThat(item && item.kind === "file" && item.space === input.space && !item.removed);
      parent = item.parent;
    }
    const path = await ancestors(tx, { space: input.space, parent });
    const items = await tx.list(
      "item",
      `json_extract(data,'$.space')=? AND coalesce(json_extract(data,'$.parent'),'')=?
   AND json_extract(data,'$.removed') IS NULL ORDER BY json_extract(data,'$.kind') DESC,json_extract(data,'$.name'),id`,
      input.space,
      parent ?? "",
    );
    return { path, items };
  });
}

export async function resolveItems(tx: Change, member: Member, ids: string[]) {
  if (!ids.length) return {} as Record<string, DriveItem>;
  const spaces = (await tx.list("space"))
    .filter((space) => canRead(space, member))
    .map((room) => room.id);
  const links = await tx.list(
    "item",
    `id IN (SELECT value FROM json_each(?))
   AND json_extract(data,'$.space') IN (SELECT value FROM json_each(?))
   AND json_extract(data,'$.removed') IS NULL`,
    JSON.stringify(ids),
    JSON.stringify(spaces),
  );
  return Object.fromEntries(links.map((item) => [item.id, item]));
}

interface LinkQuery {
  ids: string[];
  destination?: { member: string; space: string; accessSince: number; post?: string };
}

export async function links(env: Env, token: string, { ids, destination }: LinkQuery) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    if (destination) {
      const space = await access(tx, me, destination.space);
      requireThat(
        me.id === destination.member && summary(space, me).accessSince === destination.accessSince,
      );
      if (destination.post) {
        const post = await tx.get("post", destination.post);
        requireThat(post && post.space === space.id && !post.trashed);
      }
    }
    return resolveItems(tx, me, ids);
  });
}
