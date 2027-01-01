import assert from "node:assert/strict";
import { test } from "node:test";
import { history, publish, readPost, revise } from "../src/posts.ts";
import { trash } from "../src/trash.ts";
import { opening, para, prose } from "./post-data.ts";
import { pair } from "./site.ts";

test("later replies do not increase reads for targets in an earlier Entry's history", async () => {
  const { env, admin, member } = await pair();
  const { post, entry } = await publish(env, admin, opening("行程"));
  const early = await publish(env, admin, { ...opening("出发时间"), post });
  const reply = await publish(env, member, {
    ...opening(""),
    post,
    replyTo: early.entry,
    blocks: [para({ kind: "citation", entry: early.entry }, { kind: "citation", entry })],
  });
  await revise(env, member, { id: reply.entry, version: 1, blocks: [prose("另行通知")] });

  const measure = async () => {
    let reads = 0;
    const DB = new Proxy(env.DB, {
      get(db, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            const results = await db.batch(statements);
            for (const { meta } of results) reads += meta.rows_read;
            return results;
          };
        const method = Reflect.get(db, key);
        return typeof method === "function" ? method.bind(db) : method;
      },
    });
    const result = await history({ ...env, DB }, member, { id: reply.entry });
    assert.equal(result.targets[entry].seq, 1);
    assert.equal(result.targets[early.entry].summary, "出发时间");
    assert.ok(reads > 0);
    return reads;
  };
  const initial = await measure();
  await publish(env, member, { ...opening("后来回复"), post });
  assert.equal(await measure(), initial);

  await trash(env, admin, { id: early.entry, kind: "entry" });
  const edited = await history(env, member, { id: reply.entry });
  assert.deepEqual(Object.keys(edited.targets), [entry]);
  assert.deepEqual((await readPost(env, member, { id: post })).targets, {});
});
