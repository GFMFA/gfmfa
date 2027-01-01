import assert from "node:assert/strict";
import { test } from "node:test";
import { myPosts, posts, publish } from "../src/posts.ts";
import { attachmentBlock, opening } from "./post-data.ts";
import { google, png, sendUpload } from "./provider.ts";
import { org } from "./site.ts";

test("Post lists fetch just the first photo in Block order from D1", async (t) => {
  const { env, admin } = await org();
  google(t);
  const upload = (name: string) => sendUpload(env, admin, name, png, { kind: "attachment" });
  const later = await upload("第二张.png");
  const first = await upload("第一张.png");
  await publish(env, admin, {
    ...opening(""),
    blocks: [attachmentBlock(first.handle), attachmentBlock(later.handle)],
  });
  await publish(env, admin, opening("纯文字"));

  const returned: unknown[] = [];
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          const results = await db.batch(statements);
          for (const result of results) returned.push(...result.results);
          return results;
        };
      const method = Reflect.get(db, key);
      return typeof method === "function" ? method.bind(db) : method;
    },
  });
  const measured = { ...env, DB };
  for (const rows of [
    await posts(measured, admin, { space: "commons" }),
    await myPosts(measured, admin),
  ]) {
    assert.deepEqual(
      rows.map((row) => row.photo),
      [undefined, { id: first.handle, name: "第一张.png", mime: "image/png", bytes: png.length }],
    );
  }
  assert.ok(!JSON.stringify(returned).includes(later.handle), "D1 returned the unused attachment");
});

test("Post previews skip missing, unrelated and non-image handles", async (t) => {
  const { env, admin } = await org();
  google(t);
  const upload = (name: string) => sendUpload(env, admin, name, png, { kind: "attachment" });
  const last = await upload("末尾.png");
  const a = await upload("开头.png");
  const b = await upload("后备.png");
  const { entry } = await publish(env, admin, {
    ...opening(""),
    blocks: [attachmentBlock(a.handle), attachmentBlock(b.handle), attachmentBlock(last.handle)],
  });
  const check = async (id: string | undefined) => {
    assert.equal((await posts(env, admin, { space: "commons" }))[0].photo?.id, id);
    assert.equal((await myPosts(env, admin))[0].photo?.id, id);
  };
  // Simulate stale metadata without bypassing normal list reads.
  for (const [kind, owner, mime] of [
    ["attachment", crypto.randomUUID(), "image/png"],
    ["file", entry, "image/png"],
    ["attachment", entry, "Image/png"],
    ["attachment", entry, "application/pdf"],
  ]) {
    await env.DB.prepare("UPDATE handles SET kind = ?, owner_id = ?, mime = ? WHERE id = ?")
      .bind(kind, owner, mime, a.handle)
      .run();
    await check(b.handle);
  }
  await env.DB.prepare("DELETE FROM handles WHERE id = ?").bind(a.handle).run();
  await check(b.handle);
  await env.DB.prepare("DELETE FROM handles WHERE owner_id = ?").bind(entry).run();
  await check(undefined);
});
