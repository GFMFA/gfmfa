import assert from "node:assert/strict";
import { test } from "node:test";
import { acknowledge, activity, unread } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { editProfile } from "../src/directory.ts";
import { folder } from "../src/drive.ts";
import { correctName } from "../src/members.ts";
import { lock, posts, publish, readPost, revise } from "../src/posts.ts";
import { archive, createSpace, follow } from "../src/spaces.ts";
import { restore, trash, trashItem } from "../src/trash.ts";
import { opening, prose } from "./post-data.ts";
import { bootstrap, colleague, login, site } from "./site.ts";

function mention(member: string, entry: string, text = "请核对") {
  return {
    ...prose(text),
    data: [
      {
        kind: "paragraph",
        content: [
          { kind: "mention", member },
          { kind: "text", text },
          { kind: "citation", entry },
        ],
      },
    ],
  };
}

// ADR 0014 and 0018. A mention and a reply are one signal. A citation is none.
test("unfollowed Posts still deliver direct signals and deduplicate reply mentions", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const first = await bootstrap(env, messages);
  const second = await colleague(setup, first);
  const third = await colleague(setup, first, "third@example.org", "沈行");
  const { id } = await createSpace(env, first, { name: "选片" });
  const head = await publish(env, first, opening("请选三张", id));
  const member = (await home(env, first)).me.id;
  const direct = await publish(env, second, {
    ...opening("复核", id),
    post: head.post,
    blocks: [mention(member, head.entry)],
  });
  const targeted = await publish(env, third, {
    ...opening("已选", id),
    post: head.post,
    replyTo: direct.entry,
    blocks: [mention((await home(env, second)).me.id, head.entry)],
  });
  const a = await activity(env, first);
  assert.deepEqual(
    a.direct.map((s) => s.entry),
    [direct.entry],
  );
  assert.deepEqual(a.ambient, []);
  assert.deepEqual(
    (await activity(env, second)).direct.map((s) => s.entry),
    [targeted.entry],
  );
  const updated = mention(member, head.entry);
  await revise(env, third, { id: targeted.entry, version: 1, blocks: [updated] });
  await revise(env, third, {
    id: targeted.entry,
    version: 2,
    blocks: [{ ...updated, data: mention(member, head.entry, "已复核").data }],
  });
  assert.deepEqual(
    (await activity(env, first)).direct.map((s) => s.entry),
    [targeted.entry, direct.entry],
  );
});

// #107. A late acknowledgement applies to the displayed revision, not future replies.
test("ambient activity starts on follow and acknowledgements never erase unseen replies", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const member = await colleague(setup, writer);
  const room = await createSpace(env, writer, { name: "季刊" });
  const head = await publish(env, member, opening("初稿", room.id));
  const add = () => publish(env, writer, { ...opening("校对", room.id), post: head.post });
  await add();
  await follow(env, member, { ...room, following: true });
  assert.deepEqual((await activity(env, member)).ambient, []);
  const second = await add();
  const firstPage = await readPost(env, member, { id: head.post });
  assert.deepEqual(
    (await activity(env, member)).ambient.map((item) => item.entry),
    [second.entry],
  );
  const last = await add();
  await acknowledge(env, member, { post: head.post, through: firstPage.through });
  const pending = await activity(env, member);
  assert.deepEqual(
    pending.ambient.map((item) => item.entry),
    [last.entry],
  );
  assert.deepEqual(
    pending.direct.map((item) => item.entry),
    [last.entry],
  );
  await follow(env, member, { ...room, following: false });
  await follow(env, member, { ...room, following: true });
  const fresh = await activity(env, member);
  assert.deepEqual(fresh.ambient, []);
  assert.deepEqual(
    fresh.direct.map((item) => item.entry),
    [last.entry],
  );
  await acknowledge(env, member, { post: head.post, through: fresh.through });
  await acknowledge(env, member, { post: head.post, through: firstPage.through });
  assert.deepEqual((await activity(env, member)).direct, []);
  await assert.rejects(
    acknowledge(env, member, { post: head.post, through: Number.MAX_SAFE_INTEGER }),
  );
});

// #107, Attention. Restoring access never replays old unread signals.
test("Trash and archive retire both classes of unread activity", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const member = await colleague(setup, writer);
  const room = await createSpace(env, writer, { name: "校样" });
  await follow(env, member, { ...room, following: true });
  const head = await publish(env, member, opening("初稿", room.id));
  const add = () => publish(env, writer, { ...opening("第二稿", room.id), post: head.post });
  const read = async (expected: string[]) => {
    const { direct, ambient } = await activity(env, member);
    assert.deepEqual(
      direct.map((item) => item.entry),
      expected,
    );
    assert.deepEqual(
      ambient.map((item) => item.entry),
      expected,
    );
  };
  const first = await add();
  await read([first.entry]);
  const firstRemoval = await trash(env, writer, { kind: "entry", id: first.entry });
  await read([]);
  await restore(env, writer, { ...firstRemoval, id: first.entry });
  await read([]);
  await add();
  const postRemoval = await trash(env, writer, { kind: "post", id: head.post });
  await read([]);
  await restore(env, writer, { ...postRemoval, id: head.post });
  await read([]);
  await add();
  await archive(env, writer, { ...room, archive: true });
  await archive(env, writer, { ...room, archive: false });
  await read([]);
  await read([(await add()).entry]);
});

// #98 and #103. The navigation badge counts distinct unread Entries and no notices.
test("the unread summary counts each Entry once across both classes and excludes notices", async () => {
  const source = await site();
  const { env, messages } = source;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(source, lead);
  const member = (await home(env, peer)).me.id;
  const head = await publish(env, peer, opening("选稿"));
  await correctName(env, lead, { id: member, realName: "林岚" });
  await publish(env, lead, {
    ...opening("确认"),
    post: head.post,
    blocks: [mention(member, head.entry)],
  });
  await publish(env, lead, opening("另一个提议"));
  assert.equal(await unread(env, peer), 2);
  const read = await readPost(env, peer, { id: head.post });
  await acknowledge(env, peer, { post: head.post, through: read.through });
  assert.equal(await unread(env, peer), 1);
});

// #107 and #101: the read barrier applies even before a successful expiry sweep.
test("expiry hides every related reason from activity while cleanup is delayed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const setup = await site();
  const { env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const author = await colleague(setup, lead);
  const { post } = await publish(env, author, opening("内部讨论"));
  await lock(env, lead, { id: post, locked: true, reason: "锁定说明" });
  await trash(env, lead, { id: post, kind: "post", reason: "移除说明" });
  assert.match(JSON.stringify(await activity(env, author)), /锁定说明/);
  t.mock.timers.tick(30 * 86400000);
  const fresh = await login(setup, "li@example.org");
  const notices = (await activity(env, fresh)).notices;
  assert.doesNotMatch(JSON.stringify(notices), /移除说明|锁定说明/);
  assert.deepEqual(notices.map((n) => n.kind).sort(), ["lock", "trash"]);
});

// #107: a parent's deadline covers the subjects of older notices in its subtree.
test("an expired parent also hides prior reasons for the children it removed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const setup = await site();
  const { env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const writer = await colleague(setup, lead);
  const { post } = await publish(env, lead, opening("确认"));
  const { entry } = await publish(env, writer, { ...opening("旧图"), post });
  const receipt = await trash(env, lead, { kind: "entry", id: entry, reason: "请补署名" });
  await restore(env, lead, { ...receipt, id: entry });
  await trash(env, lead, { kind: "post", id: post });
  const space = "commons";
  const parent = await folder(env, lead, { space, name: "排版" });
  const child = await folder(env, writer, { space, parent: parent.id, name: "样张" });
  const prior = await trashItem(env, lead, { ...child, reason: "保密" });
  await restore(env, lead, { ...prior, id: child.id });
  await trashItem(env, lead, parent);
  const reasons = async (token: string) =>
    (await activity(env, token)).notices.flatMap((n) => (n.reason ? [n.reason] : [])).sort();
  assert.deepEqual(await reasons(writer), ["保密", "请补署名"]);
  t.mock.timers.tick(30 * 86400000);
  assert.deepEqual(await reasons(await login(setup, "li@example.org")), []);
});

// #107 and ADR 0018: equal replies need context, but a retracted opening supplies none.
test("activity identifies a reply by only a visible opening", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const author = await bootstrap(env, messages);
  const reader = await colleague(setup, author);
  const writer = await colleague(setup, author, "third@example.org", "沈行");
  const ferry = await publish(env, author, { ...opening("水声"), title: "渡口" });
  const market = await publish(env, author, opening("早市"));
  for (const head of [ferry, market]) {
    await acknowledge(env, reader, {
      post: head.post,
      through: (await activity(env, reader)).through,
    });
    await publish(env, writer, { ...opening("明天补上"), post: head.post });
  }
  const before = await activity(env, reader);
  assert.deepEqual(before.subjects, { [ferry.post]: "渡口", [market.post]: "早市" });
  await trash(env, author, { kind: "entry", id: ferry.entry });
  const after = await activity(env, reader);
  assert.equal(after.ambient.length, 2);
  assert.doesNotMatch(JSON.stringify(after), /渡口|水声/);
  assert.equal(after.subjects[market.post], "早市");
});

// #107: a mention alone is a live opening. Use its current public name, never the email.
test("a mention alone still identifies the Post across activity and listings", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const member = await bootstrap(env, messages);
  const peer = await colleague(setup, member, "lian@example.org", "连青");
  const { me } = await home(env, peer);
  const post = await publish(env, member, {
    ...opening(""),
    blocks: [
      {
        ...prose(""),
        data: [{ kind: "paragraph", content: [{ kind: "mention", member: me.id }] }],
      },
    ],
  });
  await publish(env, peer, { ...opening("我在"), post: post.post });
  const updates = await activity(env, member);
  assert.equal(updates.subjects[post.post], "@连青");
  assert.equal((await posts(env, member, { space: "commons" }))[0].summary, "@连青");
  assert.doesNotMatch(JSON.stringify(updates), /lian@example/);
});

// ADR 0018: include readable citations in the excerpt, not stale copies of their targets.
test("activity preserves the words around mentions and readable citations", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const author = await bootstrap(env, messages);
  const peer = await colleague(setup, author, "lian@example.org", "连青");
  const member = (await home(env, peer)).me.id;
  const head = await publish(env, author, opening("水声"));
  await publish(env, peer, { ...opening("好"), post: head.post });
  const response = await publish(env, author, {
    ...opening(""),
    post: head.post,
    blocks: [mention(member, head.entry, " 请看 ")],
  });
  const excerpt = async () => (await activity(env, peer)).previews[response.entry];
  assert.equal(await excerpt(), "@连青 请看 #1");
  await trash(env, author, { kind: "entry", id: head.entry });
  assert.equal(await excerpt(), "@连青 请看 此内容不可用");
});

// #107: two identical replies can come from different Members. Show only the current byline.
test("unread signals use current bylines without directory details", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const me = await bootstrap(env, messages);
  const one = await colleague(setup, me, "one@example.org", "张晓");
  const two = await colleague(setup, me, "two@example.org", "赵宁");
  const { post } = await publish(env, me, opening("还有谁一起去？"));
  await publish(env, one, { ...opening("我去"), post });
  await publish(env, two, { ...opening("我去"), post });
  const profile = (await home(env, one)).me;
  await editProfile(env, one, {
    profileVersion: profile.profileVersion,
    displayName: "阿晓",
    bio: "常去西岸",
    contacts: "",
  });
  const inbox = await activity(env, me);
  assert.deepEqual(
    inbox.direct.map((row) => row.author),
    ["赵宁", "阿晓"],
  );
  assert.deepEqual(
    inbox.ambient.map((row) => row.author),
    ["赵宁", "阿晓"],
  );
  assert.doesNotMatch(JSON.stringify(inbox), /常去西岸|@example|张晓/);
});
