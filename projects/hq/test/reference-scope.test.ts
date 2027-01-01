import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { home } from "../src/admission.ts";
import { folder } from "../src/drive.ts";
import { publish, readPost, revise } from "../src/posts.ts";
import { archive, createSpace, membership } from "../src/spaces.ts";
import { opening, prose, referenceBlock } from "./post-data.ts";
import { pair } from "./site.ts";

function observeBatches(env: Env, observe: (results: D1Result[]) => void | Promise<void>): Env {
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          const results = await db.batch(statements);
          await observe(results);
          return results;
        };
      const method = Reflect.get(db, key);
      return typeof method === "function" ? method.bind(db) : method;
    },
  });
  return { ...env, DB };
}

test("Drive links observe the latest Space watermark without reading unrelated rosters", async () => {
  const { env, admin, member } = await pair();
  const item = await folder(env, admin, { space: "commons", name: "共享" });
  const room = await createSpace(env, member, { name: "内部", private: true });
  const open = await createSpace(env, member, { name: "公开" });
  const other = await folder(env, member, { space: open.id, name: "素材" });
  const others = 100;
  const mark = (Date.now() + 60_000) * 1024;
  await env.DB.batch([
    env.DB.prepare("UPDATE spaces SET updated_at = ? WHERE id = ?").bind(mark, room.id),
    env.DB.prepare(
      `WITH RECURSIVE people(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM people WHERE i < ?)
       INSERT INTO members(id, email, real_name, activation_at, updated_at)
       SELECT 'peer-' || i, i || '@example.org', '同事' || i, 1, 1 FROM people`,
    ).bind(others),
    env.DB.prepare(
      `INSERT INTO space_members(space_id, member_id, joined_at)
       SELECT ?, id, 1 FROM members WHERE id LIKE 'peer-%'`,
    ).bind(room.id),
    env.DB.prepare(
      `INSERT INTO space_managers(space_id, member_id)
       SELECT ?, id FROM members WHERE id LIKE 'peer-%'`,
    ).bind(room.id),
    env.DB.prepare(
      `INSERT INTO space_follows(space_id, member_id, followed_at)
       SELECT ?, id, 1 FROM members WHERE id LIKE 'peer-%'`,
    ).bind(open.id),
    env.DB.prepare(
      `INSERT INTO drive_items(id, space_id, kind, name, creator_id, created_at)
       SELECT id, ?, 'folder', real_name, id, 1 FROM members WHERE id LIKE 'peer-%'`,
    ).bind(room.id),
  ]);

  let reads = 0;
  const measured = observeBatches(env, (results) => {
    for (const result of results) reads += result.meta.rows_read;
  });
  const links = [referenceBlock(item.id, "folder"), referenceBlock(other.id, "folder")];
  const repeat = (kind: "folder" | "file") => ({
    ...opening(""),
    blocks: [...links, referenceBlock(item.id, kind)],
  });
  await assert.rejects(publish(env, admin, repeat("file")), { status: 404 });
  const { post } = await publish(measured, admin, repeat("folder"));
  const page = await readPost(env, admin, { id: post });
  assert.equal(page.links[item.id].name, item.name);
  assert.equal(page.links[other.id].name, other.name);
  assert.equal(page.opening.published, mark + 1);
  assert.ok(reads > 0 && reads < others, `D1 read ${reads} rows`);
});

test("new Drive links require read access through commit while an existing link can stay", async () => {
  const { env, admin, member } = await pair();
  const room = await createSpace(env, member, { name: "私密", private: true });
  const item = await folder(env, member, { space: room.id, name: "校样" });
  const link = referenceBlock(item.id, "folder");
  const request = { ...opening(""), blocks: [link] };
  await assert.rejects(publish(env, admin, request), { status: 404 });

  const access = { id: room.id, member: (await home(env, admin)).me.id };
  await membership(env, member, { ...access, add: true });
  await archive(env, member, { ...room, archive: true });
  const first = await publish(env, admin, request);
  const reply = { ...opening(""), post: first.post, blocks: [referenceBlock(item.id, "folder")] };

  let batches = 0;
  const racing = observeBatches(env, async () => {
    // Revoke after the destination and the new link have both been read.
    if (++batches === 2) await membership(env, member, { ...access, add: false });
  });
  await assert.rejects(publish(racing, admin, reply), { status: 404 });
  await revise(env, admin, { id: first.entry, version: 1, blocks: [prose("更新"), link] });
  const page = await readPost(env, admin, { id: first.post });
  assert.equal(page.opening.summary, "更新");
  assert.deepEqual(page.links, {});
  assert.deepEqual(page.replies, []);
});
