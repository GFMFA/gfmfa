import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { home } from "../src/admission.ts";
import { drive, folder } from "../src/drive.ts";
import { createSpace, membership, overview } from "../src/spaces.ts";
import { begin, pending } from "../src/transfer.ts";
import { google, png, sendUpload, upload } from "./provider.ts";
import { org, pair } from "./site.ts";

function afterRead(env: Env, observe: (results: D1Result[]) => void | Promise<void>): Env {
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

test("Drive and pending reads stay bounded as Space membership and following grow", async () => {
  const { env, admin } = await org();
  const room = await createSpace(env, admin, { name: "制作", private: true });
  const open = await createSpace(env, admin, { name: "分享" });
  const others = 100;
  await env.DB.batch([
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
  ]);

  let rows = 0;
  const measured = afterRead(env, (results) => {
    for (const result of results) rows += result.meta.rows_read;
  });
  for (const space of [room.id, open.id]) {
    assert.deepEqual(await drive(measured, admin, { space }), { path: [], items: [] });
    assert.deepEqual(await pending(measured, admin, { space }), []);
  }
  assert.ok(rows > 0 && rows < others, `D1 read ${rows} rows`);
  const info = await overview(env, admin, room);
  assert.equal(info.members.length, others + 1);
  assert.equal(info.managers.length, others + 1);
});

test("Drive rechecks private access while resolving a File and pending uploads stay private", async (t) => {
  const { env, admin, member } = await pair();
  google(t);
  const { id: space } = await createSpace(env, member, { name: "私密", private: true });
  const { id: parent } = await folder(env, member, { space, name: "草稿" });
  const { file: item } = await sendUpload(env, member, "样图.png", png, { space, parent });
  const { me } = await home(env, admin);
  const grant = (add: boolean) => membership(env, member, { id: space, member: me.id, add });
  await grant(true);
  await begin(env, member, upload("同事.png", png, space));
  const mine = await begin(env, admin, upload("我的.png", png, space));
  assert.deepEqual(await pending(env, admin, { space }), [mine]);
  const listing = await drive(env, admin, { space, parent });
  assert.equal(listing.items[0].id, item);
  assert.deepEqual(await drive(env, admin, { space, item }), listing);

  let revoked = false;
  const racing = afterRead(env, async () => {
    if (revoked) return;
    revoked = true;
    await grant(false);
  });
  await assert.rejects(drive(racing, admin, { space, item }), { status: 404 });
  await assert.rejects(drive(env, admin, { space, parent }), { status: 404 });
  await assert.rejects(pending(env, admin, { space }), { status: 404 });
  await assert.rejects(drive(env, "", { space }), { status: 401 });
  await assert.rejects(pending(env, "", { space }), { status: 401 });
});
