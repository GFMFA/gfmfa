import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import { archive, createSpace, follow, manager, membership } from "../src/spaces.ts";
import { pair } from "./site.ts";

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
  const { spaces } = await home({ ...env, DB }, admin);
  assert.deepEqual(
    spaces.map((s) => [s.id, s.following, s.steward]),
    [
      ["commons", true, true],
      [open.id, true, false],
    ],
  );
  const payload = JSON.stringify(rows);
  assert.ok(payload.includes(open.id));
  assert.ok(!payload.includes(room.id));
  assert.ok(!payload.includes("展览日期"));
});
