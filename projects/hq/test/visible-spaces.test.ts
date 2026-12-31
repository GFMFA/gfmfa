import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { unreadWithRevision } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { posts, publish } from "../src/posts.ts";
import {
  archive,
  createSpace,
  follow,
  leave,
  manager,
  membership,
  orphans,
} from "../src/spaces.ts";
import { bin, trash } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { pair } from "./site.ts";

function capture(env: Env) {
  const rows: unknown[] = [];
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          const results = await db.batch(statements);
          for (const result of results) rows.push(...result.results);
          return results;
        };
      const value = Reflect.get(db, key);
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  return { rows, tracked: { ...env, DB } };
}

test("home reads visible Spaces and their managers from D1 without unrequested descriptions", async () => {
  const { env, admin, member } = await pair();
  const { me } = await home(env, admin);
  const open = await createSpace(env, member, { name: "春展", description: "展览日期" });
  await follow(env, admin, { ...open, following: true });
  const room = await createSpace(env, member, { name: "评审", private: true });
  const access = { ...room, member: me.id };
  await membership(env, member, { ...access, add: true });
  await manager(env, member, { ...access, appoint: true });
  await archive(env, member, { ...room, archive: true });

  const directory = await home(env, admin, { descriptions: true });
  assert.equal(directory.spaces.find((s) => s.id === open.id)?.description, "展览日期");
  const joined = directory.spaces.find((s) => s.id === room.id);
  assert.ok(joined?.archived && joined.steward);
  await membership(env, member, { ...access, add: false });

  const { rows, tracked } = capture(env);
  const { spaces } = await home(tracked, admin);
  assert.deepEqual(
    spaces.map((s) => [s.id, s.following, s.steward]),
    [
      ["commons", true, true],
      [open.id, true, false],
    ],
  );
  const payload = JSON.stringify(rows);
  assert.equal(rows.filter((row) => JSON.stringify(row).includes(open.id)).length, 1);
  assert.ok(!payload.includes(room.id));
  assert.ok(!payload.includes("展览日期"));
});

test("unread and Post lists skip other Members' management data", async () => {
  const { env, admin, member } = await pair();
  const { me } = await home(env, member);
  const open = await createSpace(env, member, { name: "秋展" });
  const { rows, tracked } = capture(env);
  await unreadWithRevision(tracked, admin);
  const unread = JSON.stringify(rows);
  assert.ok(unread.includes(open.id));
  assert.ok(!unread.includes("秋展"));
  await posts(tracked, admin, { space: "commons" });
  assert.ok(!JSON.stringify(rows).includes(me.id));
});

test("home and Trash honor actual stewardship without loading manager rosters", async () => {
  const { env, admin, member } = await pair();
  const { me } = await home(env, member);
  const open = await createSpace(env, member, { name: "策划" });
  const room = await createSpace(env, member, { name: "归档资料", private: true });
  await leave(env, member, { ...room, confirm: true });
  assert.ok((await orphans(env, admin)).some((s) => s.id === room.id));
  const { post } = await publish(env, member, { ...opening("旧版", open.id), title: "底稿" });
  await trash(env, member, { id: post, kind: "post" });

  const { rows, tracked } = capture(env);
  const { spaces } = await home(tracked, admin);
  assert.equal(spaces.find((s) => s.id === open.id)?.steward, false);
  assert.ok(!spaces.some((s) => s.id === room.id));
  assert.deepEqual(await bin(env, admin, { space: open.id }), []);
  await assert.rejects(bin(env, admin, { space: room.id }), { status: 404 });
  await manager(env, member, { ...open, member: me.id, appoint: false });
  const fallback = (await home(env, admin)).spaces.find((s) => s.id === open.id);
  assert.ok(fallback?.steward);
  assert.equal((await bin(env, admin, { space: open.id })).length, 1);
  assert.equal((await home(env, member)).spaces.find((s) => s.id === open.id)?.steward, false);
  assert.ok(!JSON.stringify(rows).includes(me.id));
});
