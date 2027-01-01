import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { home } from "../src/admission.ts";
import { ReadSession } from "../src/database.ts";
import { publish, react, readPost, revise } from "../src/posts.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { erase, restore, trash } from "../src/trash.ts";
import { attachmentBlock, opening, prose } from "./post-data.ts";
import { google, png, sendUpload } from "./provider.ts";
import { pair } from "./site.ts";

function observeReads(env: Env, observe: (results: D1Result[], batch: number) => unknown) {
  let batch = 0;
  const DB = new Proxy(env.DB, {
    get(db, key, receiver) {
      if (key === "batch") {
        return async (stmts: D1PreparedStatement[]) => {
          const results = await db.batch(stmts);
          await observe(results, ++batch);
          return results;
        };
      }
      return Reflect.get(db, key, receiver);
    },
  });
  return { ...env, DB };
}

test("the first discussion page keeps off-page replies, reactions and attachments in D1", async (t) => {
  const { env, admin, member } = await pair();
  google(t);
  const image = await sendUpload(env, admin, "开篇.png", png, { kind: "attachment" });
  const { post, entry } = await publish(env, admin, {
    ...opening(""),
    blocks: [attachmentBlock(image.handle)],
  });
  const send = (i: number) => publish(env, admin, { ...opening(`第 ${i} 条`), post });
  const removed = await send(1);
  for (let i = 2; i <= 30; i++) await send(i);
  await react(env, member, { id: entry, symbol: "👍", active: true });
  const full = await readPost(env, member, { id: post });
  assert.equal(full.count, 30);
  assert.equal(full.next, undefined);
  assert.equal(full.reactions[0].symbol, "👍");

  await send(31);
  const later = await sendUpload(env, member, "后页.png", png, { kind: "attachment", post });
  const last = await publish(env, member, {
    ...opening(""),
    blocks: [attachmentBlock(later.handle)],
    post,
  });
  await react(env, member, { id: last.entry, symbol: "👀", active: true });
  const receipt = await trash(env, admin, { id: removed.entry, kind: "entry" });

  const measured = observeReads(env, (results) => {
    const payload = JSON.stringify(results);
    assert.ok(!payload.includes(last.entry), "fetched an off-page Entry");
    assert.ok(!payload.includes(later.handle), "fetched an off-page Attachment");
  });

  // Targeting even a removed opening must produce the same first page.
  async function checkPage(expected: number) {
    const page = await readPost(measured, member, { id: post });
    assert.equal(page.count, expected);
    assert.equal(page.matched, expected);
    assert.equal(page.replies.length, 30);
    assert.equal(Boolean(page.next), expected > 30);
    assert.deepEqual(page, await readPost(env, member, { id: post, target: entry }));
    return page;
  }
  const first = await checkPage(31);
  assert.deepEqual(Object.keys(first.assets), [image.handle]);
  assert.equal(first.replies[0].seq, 3);
  assert.equal(first.reactions.length, 1);
  assert.equal(first.reactions[0].symbol, "👍");
  assert.ok((await readPost(measured, admin, { id: post })).shared);
  const second = await readPost(env, member, { id: post, cursor: first.next });
  assert.equal(second.replies.length, 1);
  assert.equal(second.replies[0].id, last.entry);
  assert.equal(second.assets[later.handle].name, "后页.png");
  assert.equal(second.reactions.length, 2);
  assert.equal(second.reactions[1].symbol, "👀");

  await restore(env, admin, { ...receipt, id: removed.entry });
  assert.equal((await checkPage(32)).replies[0].seq, 2);
  await erase(env, admin, { id: removed.entry, kind: "entry", confirm: true, fromTrash: false });
  assert.equal((await checkPage(31)).next, first.next);
  await erase(env, admin, { id: entry, kind: "entry", confirm: true, fromTrash: false });
  const erased = await checkPage(31);
  assert.ok(erased.opening.unavailable);
  assert.deepEqual(erased.assets, {});
  assert.equal(erased.next, first.next);
  await trash(env, member, { id: last.entry, kind: "entry" });
  await checkPage(30);
});

test("flat Post pages seek in either direction without reading every Entry and reaction", async () => {
  const { env, admin, member } = await pair();
  const author = (await home(env, admin)).me.id;
  const { post, entry } = await publish(env, admin, opening("排期"));
  await env.DB.batch([
    env.DB.prepare(
      `WITH RECURSIVE ids(i) AS (VALUES(2) UNION ALL SELECT i + 1 FROM ids WHERE i < 1501)
       INSERT INTO entries(id, post_id, space_id, seq, author_id, blocks, created_at, published_at, updated_at)
       SELECT printf('00000001-0000-4000-8000-%012d', i), ?, 'commons', i, ?, ?, 1, 1, 1 FROM ids`,
    ).bind(post, author, JSON.stringify(opening("收到").blocks)),
    env.DB.prepare("UPDATE posts SET last_seq = 1501 WHERE id = ?").bind(post),
    env.DB.prepare(
      `INSERT INTO reactions(entry_id, member_id, symbol, post_id, space_id)
       SELECT id, ?, '👍', post_id, space_id FROM entries WHERE post_id = ?`,
    ).bind(author, post),
  ]);

  async function readMeasured(query: Parameters<typeof readPost>[2]) {
    let rows = 0;
    const measured = observeReads(env, (results) => {
      for (const result of results) rows += result.meta.rows_read;
    });
    const page = await readPost(measured, member, query);
    assert.ok(rows > 0, "did not observe any D1 reads");
    assert.ok(rows < 500, `scanned the Post (${rows} rows read)`);
    return page;
  }
  for (const order of ["oldest", "newest"] as const) {
    for (const view of ["discussion", "table"] as const) {
      const query = { id: post, view, order, filter: " " };
      const page = (cursor?: string) => readMeasured({ ...query, cursor });
      const first = await page();
      assert.equal(first.opening.id, entry);
      assert.equal(first.replies[0].seq, order === "oldest" ? 2 : 1501);
      assert.equal(first.previous, undefined);
      assert.ok(first.next);
      assert.deepEqual(await readMeasured({ ...query, target: entry }), first);
      const middle = await readMeasured({
        ...query,
        target: "00000001-0000-4000-8000-000000000750",
      });
      assert.equal(middle.replies[15].seq, 750);
      assert.ok(middle.next);
      const following = await page(middle.next);
      assert.equal(following.reactions.length, 31);
      assert.equal(following.replies[0].seq, order === "oldest" ? 765 : 735);
      assert.ok(following.previous);
      assert.deepEqual(await page(following.previous), middle);
    }
  }

  const newest = { id: post, order: "newest" as const };
  const first = await readMeasured(newest);
  await erase(env, admin, {
    id: first.replies[29].id,
    kind: "entry",
    confirm: true,
    fromTrash: false,
  });
  const next = await readMeasured({ ...newest, cursor: first.next });
  assert.equal(next.count, 1499);
  assert.equal(next.replies[0].seq, 1471);
  const back = await readMeasured({ ...newest, cursor: next.previous });
  assert.equal(back.replies.length, 29);
  assert.equal(back.previous, undefined);
  assert.ok(back.next);
  await assert.rejects(
    readPost(env, member, { ...newest, target: first.replies[29].id }),
    /此内容不可用/,
  );

  const outside = next.replies[0];
  const tail = await publish(env, admin, { ...opening("更新"), post, replyTo: outside.id });
  const jump = await readMeasured({ id: post, target: tail.entry });
  assert.equal(jump.count, 1500);
  assert.equal(jump.replies[29].id, tail.entry);
  assert.equal(jump.targets[outside.id].seq, outside.seq);
  assert.ok(jump.previous);
  assert.equal(jump.next, undefined);
});

test("an attachment-heavy page resolves its final handle within the D1 binding limit", async (t) => {
  const { env, admin, member } = await pair();
  google(t);
  const author = (await home(env, admin)).me.id;
  const { post } = await publish(env, admin, opening("相册"));
  // Unavailable handles keep the lookup large without storing 52,200 binaries in the fixture.
  await env.DB.batch([
    env.DB.prepare(
      `WITH RECURSIVE ids(i) AS (VALUES(0) UNION ALL SELECT i + 1 FROM ids WHERE i + 1 < 29 * 1800)
       INSERT INTO entries(id, post_id, space_id, seq, author_id, blocks, created_at, published_at, updated_at)
       SELECT printf('00000001-0000-4000-8000-%012d', i / 1800), ?, 'commons', i / 1800 + 2, ?,
         json_group_array(json_object('type', 'attachment', 'schemaVersion', 1,
           'id', printf('00000002-0000-4000-8000-%012d', i),
           'data', json_object('handle', printf('00000003-0000-4000-8000-%012d', i)))),
         1, 1, 1 FROM ids GROUP BY i / 1800`,
    ).bind(post, author),
    env.DB.prepare("UPDATE posts SET last_seq = 30 WHERE id = ?").bind(post),
  ]);
  const { handle } = await sendUpload(env, member, "末张.png", png, { kind: "attachment", post });
  await publish(env, member, { ...opening(""), post, blocks: [attachmentBlock(handle)] });

  const sql = ReadSession.prototype.sql;
  t.mock.method(
    ReadSession.prototype,
    "sql",
    function (this: ReadSession, ...args: Parameters<typeof sql>) {
      for (const value of args.slice(1)) {
        if (typeof value === "string") assert.ok(Buffer.byteLength(value) <= 2_000_000);
      }
      return sql.apply(this, args);
    },
  );
  let batches = 0;
  const page = await readPost(
    observeReads(env, () => ++batches),
    admin,
    { id: post },
  );
  assert.equal(page.assets[handle].name, "末张.png");
  assert.equal(page.shared, true);
  assert.equal(batches, 2);
});

test("the first discussion page rechecks edits and access while resolving attachments", async (t) => {
  const { env, admin, member } = await pair();
  google(t);
  const space = (await createSpace(env, admin, { name: "底片", private: true })).id;
  const membershipKey = { id: space, member: (await home(env, member)).me.id };
  await membership(env, admin, { ...membershipKey, add: true });
  const image = await sendUpload(env, admin, "原稿.png", png, { kind: "attachment", space });
  const { post, entry } = await publish(env, admin, {
    ...opening("", space),
    blocks: [attachmentBlock(image.handle)],
  });

  function duringRead(change: () => Promise<unknown>) {
    const concurrent = observeReads(env, async (_, batch) => {
      if (batch === 1) await change();
    });
    return readPost(concurrent, member, { id: post });
  }

  const edited = await duringRead(() =>
    revise(env, admin, { id: entry, version: 1, blocks: [prose("新稿")] }),
  );
  assert.equal(edited.opening.summary, "新稿");
  assert.deepEqual(edited.assets, {});
  await assert.rejects(
    duringRead(() => membership(env, admin, { ...membershipKey, add: false })),
    /此内容不可用/,
  );
});
