import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { home } from "../src/admission.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { app, google, png, sendUpload, upload } from "./provider.ts";
import { org, pair } from "./site.ts";

test("upload checks stay bounded as a private Space grows", async (t) => {
  const { env, admin, member } = await pair();
  google(t);
  const room = await createSpace(env, admin, { name: "摄影", private: true });
  const { me } = await home(env, member);
  await membership(env, admin, { ...room, member: me.id, add: true });
  const peers = 96;
  await env.DB.batch([
    env.DB.prepare(
      `WITH RECURSIVE people(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM people WHERE i < ?)
       INSERT INTO members(id, email, real_name, activation_at, updated_at)
       SELECT 'peer-' || i, i || '@example.org', '同事' || i, 1, 1 FROM people`,
    ).bind(peers),
    env.DB.prepare(
      `INSERT INTO space_members(space_id, member_id, joined_at)
       SELECT ?, id, 1 FROM members WHERE id LIKE 'peer-%'`,
    ).bind(room.id),
  ]);

  let rows = 0;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          const results = await db.batch(statements);
          for (const result of results) rows += result.meta.rows_read;
          return results;
        };
      const value = Reflect.get(db, key);
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  await sendUpload({ ...env, DB }, member, "照片.png", png, { space: room.id, kind: "attachment" });
  assert.ok(rows > 0 && rows < peers, `Upload batches read ${rows} rows`);
});

test("revoking private access while Drive accepts a File prevents publication", async (t) => {
  const { env, admin, member } = await pair();
  const room = await createSpace(env, admin, { name: "原稿", private: true });
  const { me } = await home(env, member);
  const grant = (add: boolean) => membership(env, admin, { ...room, member: me.id, add });
  const client = app(env, member);
  const file = upload("封面.png", png, room.id);
  await grant(true);
  google(t);
  assert.equal((await client.post("begin", file)).status, 200);
  const provider = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const response = await provider(input, init);
    if (init?.method === "PUT" && response.status === 201) await grant(false);
    return response;
  });

  const sent = await client.put(file.id, `bytes 0-${png.length - 1}/${png.length}`, png);
  assert.equal(sent.status, 404);
  assert.equal((await client.post("resume", file)).status, 404);
  const listing = await app(env, admin).post("drive", { space: room.id });
  assert.deepEqual((await listing.json<{ items: unknown[] }>()).items, []);
  await grant(true);
  const pending = await client.post("pending", { space: room.id });
  assert.deepEqual(
    (await pending.json<{ id: string }[]>()).map((item) => item.id),
    [file.id],
  );
});

function beforeUploadCommit(env: Env, run: () => Promise<void>) {
  let pending = true;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          // Let the paired transfer and Space reads finish before interleaving the other request.
          if (pending && statements.length > 2) {
            pending = false;
            await run();
          }
          return db.batch(statements);
        };
      const value = Reflect.get(db, key);
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  return { ...env, DB };
}

test("a late begin preserves completed uploads and respects File erasure", async (t) => {
  const { env, admin } = await org();
  const client = app(env, admin);
  google(t);
  for (const erase of [false, true]) {
    const file = upload(erase ? "擦除.png" : "完成.png", png);
    let winner: { file: string; handle: string } | undefined;
    const delayed = beforeUploadCommit(env, async () => {
      assert.equal((await client.post("begin", file)).status, 200);
      const sent = await client.put(file.id, `bytes 0-${png.length - 1}/${png.length}`, png);
      assert.equal(sent.status, 200);
      winner = await sent.json<{ file: string; handle: string }>();
      if (erase) {
        const request = { id: winner.file, version: 1, confirm: true, fromTrash: false };
        assert.equal((await client.post("eraseItem", request)).status, 200);
      }
    });
    const result = await app(delayed, admin).post("begin", file);
    assert.ok(winner?.handle);
    if (erase) {
      assert.equal(result.status, 404);
      assert.equal((await client.post("resume", file)).status, 404);
    } else {
      assert.deepEqual(await result.json(), winner);
      assert.deepEqual(await (await client.post("resume", file)).json(), winner);
    }
  }
});

test("an expired upload closed during registration stays closed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 2, 3, 10) });
  const { env, admin } = await org();
  const client = app(env, admin);
  google(t);
  const file = upload("放弃.png", png);
  const { space, batch } = file;
  assert.equal((await client.post("begin", file)).status, 200);
  t.mock.timers.tick(25 * 3600000);
  const delayed = beforeUploadCommit(env, async () => {
    assert.equal((await client.post("closeBatch", { space, batch })).status, 200);
  });
  assert.equal((await app(delayed, admin).post("begin", file)).status, 404);
  assert.deepEqual(await (await client.post("pending", { space })).json(), []);
});

test("a final chunk cannot publish over a renewed transfer", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 2, 3, 10) });
  const { env, admin } = await org();
  const client = app(env, admin);
  google(t);
  const file = upload("续期.png", png);
  assert.equal((await client.post("begin", file)).status, 200);
  const delayed = beforeUploadCommit(env, async () => {
    t.mock.timers.tick(25 * 3600000);
    assert.equal((await client.post("resume", file)).status, 200);
  });
  const range = `bytes 0-${png.length - 1}/${png.length}`;
  assert.equal((await app(delayed, admin).put(file.id, range, png)).status, 404);
  assert.equal((await client.put(file.id, range, png)).status, 200);
  const listing = await client.post("drive", { space: file.space });
  assert.equal((await listing.json<{ items: unknown[] }>()).items.length, 1);
});
