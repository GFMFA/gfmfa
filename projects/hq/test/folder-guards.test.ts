import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { drive, folder, organize } from "../src/drive.ts";
import type { DriveItem } from "../src/records.ts";
import { createSpace } from "../src/spaces.ts";
import { org } from "./site.ts";

// Miniflare accepts strings larger than D1's per-parameter limit.
const bindingLimit: ProxyHandler<D1PreparedStatement> = {
  get(statement, key) {
    if (key === "bind")
      return (...args: unknown[]) => {
        for (const arg of args) {
          if (typeof arg !== "string") continue;
          const bytes = Buffer.byteLength(arg);
          assert.ok(bytes <= 2_000_000, `D1 string parameter is ${bytes} bytes`);
        }
        return statement.bind(...args);
      };
    const method = Reflect.get(statement, key);
    return typeof method === "function" ? method.bind(statement) : method;
  },
};

function watchBatches(env: Env, beforeCommit?: () => Promise<unknown>) {
  const batches: D1Result[][] = [];
  let calls = 0;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "prepare") return (sql: string) => new Proxy(db.prepare(sql), bindingLimit);
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          // The first batch reads the Space. Interleave another writer just before the commit.
          if (++calls === 2) await beforeCommit?.();
          const results = await db.batch(statements);
          batches.push(results);
          return results;
        };
      const method = Reflect.get(db, key);
      return typeof method === "function" ? method.bind(db) : method;
    },
  });
  return { tracked: { ...env, DB }, batches };
}

function levelId(n: number) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

async function nest(env: Env, root: DriveItem, levels: number) {
  await env.DB.prepare(
    `WITH RECURSIVE levels(n, id, parent) AS (
       VALUES (0, ?, NULL)
       UNION ALL
       SELECT n + 1, printf('00000000-0000-4000-8000-%012d', n + 1), id FROM levels WHERE n < ?
     )
     INSERT INTO drive_items(id, space_id, parent_id, kind, name, creator_id, created_at)
     SELECT id, ?, parent, 'folder', '层' || n, ?, ? FROM levels WHERE n > 0`,
  )
    .bind(root.id, levels, root.space, root.creator, root.created)
    .run();
}

test("a deep Folder checks only its path with the same batch size as a shallow Folder", async () => {
  const { env, admin } = await org();
  const root = await folder(env, admin, { space: "commons", name: "起点" });
  await nest(env, root, 1000);

  async function measure(parent: string) {
    const { tracked, batches } = watchBatches(env);
    const child = await folder(tracked, admin, { space: "commons", parent, name: "成品" });
    const view = await drive(env, admin, { space: "commons", parent });
    assert.ok(view.items.some((item) => item.id === child.id));
    const commit = batches.at(-1);
    assert.ok(commit);
    return {
      depth: view.path.length,
      statements: commit.length,
      rows: commit.reduce((sum, result) => sum + result.meta.rows_read, 0),
    };
  }
  const shallow = await measure(root.id);
  const deep = await measure(levelId(120));
  assert.equal(deep.depth, 121);
  assert.equal(deep.statements, shallow.statements);
  assert.ok(deep.rows <= shallow.rows + 2 * deep.depth, `D1 read ${deep.rows} rows`);
});

test("a move rechecks the last group of ancestors even without a Drive version change", async () => {
  const { env, admin } = await org();
  const space = "commons";
  const moving = await folder(env, admin, { space, name: "待移动" });
  const top = await folder(env, admin, { space, name: "项目" });
  // One JSON parameter with 21,001 UUID pairs would exceed D1's 2 MB limit.
  const levels = 21_000;
  await nest(env, top, levels);
  const { tracked } = watchBatches(env, () =>
    env.DB.prepare("UPDATE drive_items SET parent_id = ? WHERE id = ?")
      .bind(moving.id, top.id)
      .run(),
  );
  await assert.rejects(
    organize(tracked, admin, {
      id: moving.id,
      version: moving.version,
      name: moving.name,
      parent: levelId(levels),
    }),
    /子文件夹/,
  );
  const view = await drive(env, admin, { space, parent: moving.id });
  assert.deepEqual(
    view.items.map((item) => item.id),
    [top.id],
  );
});

test("every ancestor must still be a live Folder in the target Space at commit", async () => {
  const { env, admin } = await org();
  const space = "commons";
  const other = await createSpace(env, admin, { name: "其他空间" });
  const root = await folder(env, admin, { space, name: "项目" });
  const middle = await folder(env, admin, { space, parent: root.id, name: "资料" });
  const target = await folder(env, admin, { space, parent: middle.id, name: "目标" });
  const input = { space, parent: target.id, name: "成品" };
  const update = (spaceId: string, kind: string, removed: string | null) =>
    env.DB.prepare(
      "UPDATE drive_items SET space_id = ?, kind = ?, removed_root_id = ? WHERE id = ?",
    )
      .bind(spaceId, kind, removed, middle.id)
      .run();
  for (const change of [
    () => update(space, "folder", middle.id),
    () => update(space, "file", null),
    () => update(other.id, "folder", null),
  ]) {
    const { tracked } = watchBatches(env, change);
    await assert.rejects(folder(tracked, admin, input), { status: 404 });
    await update(space, "folder", null);
    assert.deepEqual((await drive(env, admin, input)).items, []);
  }
});
