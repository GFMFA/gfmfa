import assert from "node:assert/strict";
import { test } from "node:test";
import { activity } from "../src/activity.ts";
import worker from "../src/index.ts";
import { history, lock, pin, posts, publish, react, readPost } from "../src/posts.ts";
import { archive, createSpace } from "../src/spaces.ts";
import { bin, erase, restore, trash } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { bootstrap, colleague, login, noWrites, site } from "./site.ts";

// #100, ADR 0018: recoverable collaboration protects the Post itself.
test("retracting an opening hides its title and history without touching later replies", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const other = await bootstrap(env, messages);
  const author = await colleague(setup, other);
  const post = await publish(env, author, { ...opening("预算"), title: "初稿" });
  const reply = await publish(env, other, {
    ...opening("请保留"),
    post: post.post,
    replyTo: post.entry,
  });
  await react(env, other, { id: post.entry, symbol: "👍", active: true });
  await assert.rejects(trash(env, author, { kind: "post", id: post.post }), /撤回主帖/);
  const receipt = await trash(env, author, { kind: "entry", id: post.entry });
  const page = await readPost(env, other, { id: post.post });
  assert.equal(page.opening.seq, 1);
  assert.ok(page.opening.unavailable);
  assert.doesNotMatch(JSON.stringify(page), /预算|初稿/);
  assert.doesNotMatch(JSON.stringify(await posts(env, other, { space: "commons" })), /预算|初稿/);
  assert.deepEqual(
    page.replies.map((row) => row.summary),
    ["请保留"],
  );
  assert.deepEqual(page.reactions, []);
  await assert.rejects(history(env, other, { id: post.entry }));
  assert.deepEqual(
    (await bin(env, author, { space: "commons" })).map((row) => row.id),
    [post.entry],
  );
  await restore(env, author, { ...receipt, id: post.entry });
  assert.equal((await readPost(env, other, { id: post.post })).opening.title, "初稿");
  await trash(env, other, { kind: "entry", id: reply.entry });
  await assert.rejects(trash(env, author, { kind: "post", id: post.post }), /撤回主帖/);
});

// #100. A parent's removal never changes an independent removal's clock or actor.
test("steward removal of a Post respects independent replies, notices and pin reset", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const author = await colleague(setup, orgAdmin);
  const head = await publish(env, author, opening("初稿"));
  const a = await publish(env, author, { ...opening("自己的旧回复"), post: head.post });
  const b = await publish(env, author, { ...opening("其他回复"), post: head.post });
  const single = await trash(env, author, { kind: "entry", id: a.entry });
  const [prior] = await bin(env, author, { space: "commons" });
  await pin(env, orgAdmin, { id: head.post, pinned: true });
  const group = await trash(env, orgAdmin, { kind: "post", id: head.post, reason: "内容重复" });
  await assert.rejects(readPost(env, author, { id: head.post }));
  await assert.rejects(restore(env, author, { ...group, id: head.post }));
  await assert.rejects(restore(env, author, { ...single, id: a.entry }), /帖子/);
  await assert.rejects(restore(env, orgAdmin, { ...group, id: b.entry }));
  assert.deepEqual(await posts(env, orgAdmin, { space: "commons" }), []);
  assert.equal((await activity(env, author)).notices[0].reason, "内容重复");
  const record = (await bin(env, orgAdmin, { space: "commons" })).find((r) => r.id === a.entry);
  assert.equal(record?.expires, prior.expires);
  await restore(env, orgAdmin, { ...group, id: head.post });
  assert.ok(!(await posts(env, orgAdmin, { space: "commons" }))[0].pinned);
  assert.deepEqual(
    (await readPost(env, author, { id: head.post })).replies.map((r) => r.seq),
    [3],
  );
  await restore(env, author, { ...single, id: a.entry });
  assert.deepEqual(
    (await readPost(env, orgAdmin, { id: head.post })).replies.map((r) => r.seq),
    [2, 3],
  );
});

// Sensitive erasure is available during a lock. It scrubs earlier reasons and edit payloads.
test("a locked Post permits only steward Trash and authorized sensitive erasure", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const root = await publish(env, orgAdmin, opening("校对"));
  const reply = await publish(env, writer, { ...opening("错误版本"), post: root.post });
  const receipt = await trash(env, orgAdmin, {
    kind: "entry",
    id: reply.entry,
    reason: "姓名误植",
  });
  await assert.rejects(
    erase(env, writer, {
      kind: "entry",
      id: reply.entry,
      confirm: true,
      ...receipt,
      fromTrash: true,
    }),
  );
  await restore(env, orgAdmin, { ...receipt, id: reply.entry });
  await lock(env, orgAdmin, { id: root.post, locked: true });
  await assert.rejects(trash(env, writer, { kind: "entry", id: reply.entry }), /锁定/);
  await assert.rejects(
    erase(env, writer, { kind: "entry", id: reply.entry, confirm: false, fromTrash: false }),
  );
  await erase(env, writer, { kind: "entry", id: reply.entry, confirm: true, fromTrash: false });
  await assert.rejects(history(env, orgAdmin, { id: reply.entry }));
  assert.doesNotMatch(JSON.stringify(await activity(env, writer)), /误植/);
  const result = await readPost(env, orgAdmin, { id: root.post });
  assert.deepEqual(result.replies, []);
  await lock(env, orgAdmin, { id: root.post, locked: false });
  const next = await publish(env, writer, { ...opening("修正"), post: root.post });
  assert.equal(next.seq, 3);
});

// #100. Only the steward can purge a whole Post over recoverable collaborator work.
test("permanent Post erasure handles independent removals and reopens solo authorship", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const steward = await bootstrap(env, messages);
  const writer = await colleague(setup, steward);
  const other = await colleague(setup, steward, "other@example.org");
  const master = await publish(env, writer, opening("记录"));
  const child = await publish(env, other, { ...opening("第二版"), post: master.post });
  const firstRemoval = await trash(env, other, { kind: "entry", id: child.entry });
  const remove = { kind: "post" as const, id: master.post, fromTrash: false, confirm: true };
  await assert.rejects(erase(env, writer, remove));
  await erase(env, steward, remove);
  await assert.rejects(readPost(env, other, { id: master.post }));
  assert.deepEqual(await bin(env, other, { space: "commons" }), []);
  await assert.rejects(restore(env, other, { ...firstRemoval, id: child.entry }));
  const second = await publish(env, writer, opening("再版"));
  const reply = await publish(env, other, { ...opening("临时"), post: second.post });
  await erase(env, other, { ...remove, kind: "entry", id: reply.entry });
  const receipt = await trash(env, writer, { kind: "post", id: second.post });
  await erase(env, writer, { ...remove, id: second.post, ...receipt, fromTrash: true });
  assert.deepEqual(await posts(env, writer, { space: "commons" }), []);
});

// #107. Thirty exact days, including archived time, even across a failed ledger write.
test("scheduled expiry retries in archived Spaces and scrubs prior free text", async (t) => {
  const setup = await site();
  const { env, messages } = setup;
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1, 12) });
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const room = await createSpace(env, orgAdmin, { name: "排版" });
  const head = await publish(env, writer, opening("小样", room.id));
  const receipt = await trash(env, orgAdmin, { id: head.post, kind: "post", reason: "排版测试" });
  await archive(env, orgAdmin, { ...room, archive: true });
  const run = (service = env) => worker.scheduled({ scheduledTime: Date.now() }, service);
  t.mock.timers.tick(30 * 86400000 - 900000);
  await run();
  assert.match(JSON.stringify(await activity(env, writer)), /排版测试/);
  t.mock.timers.tick(900000);
  await run(noWrites(env));
  const authorized = await login(setup, env.OWNER);
  assert.deepEqual(await bin(env, authorized, { space: room.id }), []);
  await assert.rejects(restore(env, authorized, { ...receipt, id: head.post }));
  t.mock.timers.tick(900000);
  await run();
  const again = await login(setup, "li@example.org");
  assert.doesNotMatch(JSON.stringify(await activity(env, again)), /排版测试/);
});

// ADR 0018. An erased opening has no owner, but the discussion still belongs to its Space.
test("a steward can still manage the discussion after erasure of its opening", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const writer = await colleague(setup, lead);
  const head = await publish(env, writer, opening("旧说明"));
  await publish(env, lead, { ...opening("请保留讨论"), post: head.post });
  await erase(env, writer, { kind: "entry", id: head.entry, fromTrash: false, confirm: true });
  const target = { kind: "post" as const, id: head.post };
  await assert.rejects(trash(env, writer, target));
  const receipt = await trash(env, lead, target);
  await restore(env, lead, { ...receipt, id: head.post });
  const view = await readPost(env, lead, { id: head.post });
  assert.ok(view.opening.unavailable);
  assert.equal(view.replies[0].summary, "请保留讨论");
  await erase(env, lead, { ...target, fromTrash: false, confirm: true });
  await assert.rejects(readPost(env, lead, target));
});

// #107. An independent steward removal keeps its priority under the Post.
test("an author cannot bypass a steward removal by purging the whole Post", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const head = await publish(env, writer, opening("排期"));
  const child = await publish(env, writer, { ...opening("分工"), post: head.post });
  const receipt = await trash(env, orgAdmin, { kind: "entry", id: child.entry });
  await assert.rejects(
    erase(env, writer, { id: head.post, kind: "post", fromTrash: false, confirm: true }),
  );
  await restore(env, orgAdmin, { ...receipt, id: child.entry });
  assert.equal((await readPost(env, writer, { id: head.post })).replies[0].summary, "分工");
});

// #100. The author's right over their own retraction survives a change in participation.
test("an author can purge a retraction after the last collaborator erases their reply", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const peer = await bootstrap(env, messages);
  const author = await colleague(setup, peer);
  const head = await publish(env, author, opening("底稿"));
  const child = await publish(env, peer, { ...opening("暂存"), post: head.post });
  const receipt = await trash(env, author, { kind: "entry", id: head.entry });
  await erase(env, peer, { kind: "entry", id: child.entry, fromTrash: false, confirm: true });
  await erase(env, author, {
    kind: "entry",
    id: head.entry,
    ...receipt,
    fromTrash: true,
    confirm: true,
  });
  assert.deepEqual(await bin(env, author, { space: "commons" }), []);
  assert.equal((await readPost(env, peer, { id: head.post })).opening.unavailable, true);
});

// #107: chronological order belongs to a Post even after its opening is retracted.
test("chronological listings keep a retracted opening in its original position", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const reader = await bootstrap(env, messages);
  const author = await colleague(setup, reader);
  const first = await publish(env, author, opening("甲"));
  const second = await publish(env, author, opening("乙"));
  const last = await publish(env, author, opening("丙"));
  await publish(env, reader, { ...opening("回复"), post: second.post });
  await trash(env, author, { kind: "entry", id: second.entry });
  const rows = await posts(env, reader, { space: "commons", order: "created" });
  assert.deepEqual(
    rows.map((row) => row.id),
    [last.post, second.post, first.post],
  );
});

// #107: the contents of a Post can change between two Trash events.
test("the previous removal cannot authorize a purge of a revised discussion", async () => {
  const { env, messages } = await site();
  const member = await bootstrap(env, messages);
  const { post } = await publish(env, member, opening("初稿"));
  const target = { id: post, kind: "post" as const };
  await trash(env, member, target);
  const [first] = await bin(env, member, { space: "commons" });
  await restore(env, member, first);
  await publish(env, member, { ...opening("新内容"), post });
  await trash(env, member, target);
  await assert.rejects(
    erase(env, member, { ...first, ...target, fromTrash: true, confirm: true }),
    /已变化/,
  );
  const [next] = await bin(env, member, { space: "commons" });
  await restore(env, member, next);
  assert.equal((await readPost(env, member, target)).replies[0].summary, "新内容");
});

// #107: delayed restoration must refer to the same removal the Member saw.
test("a delayed restore cannot undo a second removal", async () => {
  const { env, messages } = await site();
  const member = await bootstrap(env, messages);
  const space = "commons";
  const { post } = await publish(env, member, opening("等待校对"));
  const target = { id: post, kind: "post" as const };
  await trash(env, member, target);
  const [first] = await bin(env, member, { space });
  await restore(env, member, first);
  await trash(env, member, target);
  await assert.rejects(restore(env, member, first), /已变化/);
  assert.deepEqual(await posts(env, member, { space }), []);
});

// #107: show enough context for a decision, without disclosing a removed parent.
test("Trash distinguishes identical replies only by still-readable Posts", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const author = await bootstrap(env, messages);
  const reader = await colleague(setup, author);
  const first = await publish(env, author, { ...opening("六点见"), title: "早市" });
  const second = await publish(env, author, { ...opening("七点见"), title: "渡口" });
  const remove = async (post: string) => {
    const reply = await publish(env, reader, { ...opening("收到"), post });
    await trash(env, reader, { kind: "entry", id: reply.entry });
    return reply.entry;
  };
  const a = await remove(first.post);
  const b = await remove(second.post);
  const mine = () => bin(env, reader, { space: "commons" });
  const replies = await mine();
  assert.equal(replies.find((row) => row.id === a)?.context, "早市");
  assert.equal(replies.find((row) => row.id === b)?.context, "渡口");
  await trash(env, author, { kind: "entry", id: first.entry });
  await trash(env, author, { kind: "post", id: second.post });
  assert.doesNotMatch(JSON.stringify(await mine()), /早市|渡口|六点见|七点见/);
  const parent = (await bin(env, author, { space: "commons" })).find(
    (row) => row.id === second.post,
  );
  assert.match(parent?.label ?? "", /渡口/);
});
