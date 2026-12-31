import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { home } from "../src/admission.ts";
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

  // Targeting the opening takes the full index path and must produce the same first page.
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
