import assert from "node:assert/strict";
import { test } from "node:test";
import { activity } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { editProfile } from "../src/directory.ts";
import { drive, folder, organize } from "../src/drive.ts";
import {
  citations,
  history,
  lock,
  myPosts,
  pin,
  posts,
  publish,
  react,
  readPost,
  revise,
} from "../src/posts.ts";
import { archive, createSpace, membership } from "../src/spaces.ts";
import { begin, chunk } from "../src/transfer.ts";
import { erase, trash } from "../src/trash.ts";
import { attachmentBlock, opening, para, prose, referenceBlock, web } from "./post-data.ts";
import { google, png, sendUpload, stored, upload } from "./provider.ts";
import { bootstrap, colleague, org, pair, site } from "./site.ts";

// #107 optional title, #96, retryable writes and ADR 0018. The same operation may arrive twice.
test("one untitled Post appears once after a submission retry", async () => {
  const { env, admin: member } = await org();
  const request = opening("南窗的光线适合拍摄。");
  const [a, b] = await Promise.all([publish(env, member, request), publish(env, member, request)]);
  assert.equal(a.seq, 1);
  assert.deepEqual(a, b);
  const list = await posts(env, member, { space: "commons" });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, a.post);
  assert.equal(list[0].title, "");
  assert.equal(list[0].summary, "南窗的光线适合拍摄。");
  assert.equal(list[0].replies, 0);
  await assert.rejects(publish(env, member, opening("  ")), /内容/);
});

// ADR 0018. Direct replies and inline citations are independent relationships.
test("concurrent replies receive unique chronological numbers and cannot target another Post", async () => {
  const { env, admin: member } = await org();
  const first = await publish(env, member, { ...opening("天窗"), title: "取景" });
  const another = await publish(env, member, opening("楼下"));
  const reply = (label: string) => ({ ...opening(label), post: first.post, replyTo: first.entry });
  const one = await Promise.all(
    ["甲", "乙", "丙"].map((label) => publish(env, member, reply(label))),
  );
  assert.deepEqual(one.map((r) => r.seq).sort(), [2, 3, 4]);
  await assert.rejects(publish(env, member, { ...reply("错帖"), replyTo: another.entry }));
  const cite = (entry: string) => ({
    ...reply("引文"),
    blocks: [
      {
        ...prose(""),
        data: [
          {
            kind: "paragraph",
            content: [
              { kind: "citation", entry },
              { kind: "citation", entry: first.entry },
            ],
          },
        ],
      },
    ],
  });
  await assert.rejects(publish(env, member, cite(another.entry)));
  await publish(env, member, cite(one[1].entry));
  const reading = await readPost(env, member, { id: first.post });
  assert.equal(reading.opening.title, "取景");
  assert.deepEqual(
    reading.replies.map((r) => r.seq),
    [2, 3, 4, 5],
  );
  assert.equal(reading.replies.at(-1)?.replyTo, first.entry);
  assert.equal(
    (await posts(env, member, { space: "commons" })).find((p) => p.id === first.post)?.replies,
    4,
  );
});

test("later replies do not increase D1 reads when choosing citations for an earlier Entry", async () => {
  const { env, admin } = await org();
  const { post } = await publish(env, admin, opening("首帖"));
  const reply = (text: string) => publish(env, admin, { ...opening(text), post });
  const removed = await reply("撤回");
  await reply("可引用");
  const editing = await reply("正在编辑");
  await trash(env, admin, { kind: "entry", id: removed.entry });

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
    const choices = await citations({ ...env, DB }, admin, { id: post, before: editing.seq });
    assert.deepEqual(
      choices.map((row) => row.seq),
      [1, 3],
    );
    assert.ok(reads > 0);
    return reads;
  };

  const initial = await measure();
  await reply("后来回复");
  assert.equal(await measure(), initial);
  assert.deepEqual(
    (await citations(env, admin, { id: post })).map((row) => row.seq),
    [1, 3, 4, 5],
  );
});

// #107 stale edits. Stewardship never grants authorship.
test("only the author can edit the current version and readers see title history", async () => {
  const { env, admin: orgAdmin, member: writer } = await pair();
  const first = await publish(env, writer, { ...opening("北门"), title: "集合地点" });
  const revised = { id: first.entry, title: "集合时间", version: 1, blocks: [prose("八点")] };
  await assert.rejects(revise(env, orgAdmin, revised));
  await revise(env, writer, revised);
  await assert.rejects(revise(env, writer, { ...revised, title: "旧草稿" }), /版本|更新/);
  const { versions } = await history(env, orgAdmin, { id: first.entry });
  assert.deepEqual(
    versions.map((v) => [v.title, v.summary]),
    [
      ["集合地点", "北门"],
      ["集合时间", "八点"],
    ],
  );
  assert.equal((await readPost(env, orgAdmin, { id: first.post })).opening.title, "集合时间");
});

// #107 counts encoded bytes, not JS code units. 333334 Hanzi alone are 1000002 bytes.
test("the encoded Entry size cap applies to publishing and editing", async () => {
  const { env, admin: member } = await org();
  const large = opening("雨".repeat(333334));
  await assert.rejects(publish(env, member, large), /1 MB/);
  const kept = await publish(env, member, opening("小雨"));
  await assert.rejects(
    revise(env, member, { id: kept.entry, version: 1, blocks: large.blocks }),
    /1 MB/,
  );
  const list = await posts(env, member, { space: "commons" });
  assert.deepEqual(
    list.map((item) => item.summary),
    ["小雨"],
  );

  // Long links can exceed the encoded limit even when their visible labels are short.
  const urlBatch = (n: number, ch: string) =>
    Array.from({ length: n }, (_, i) => web(`https://example.org/${ch.repeat(3800)}/${i}`, ch));
  const linkPost = await publish(env, member, {
    ...opening(""),
    blocks: [para(...urlBatch(120, "u"))],
  });
  await revise(env, member, {
    id: linkPost.entry,
    version: 1,
    blocks: [prose("a".repeat(950_000))],
  });
  await assert.rejects(
    publish(env, member, { ...opening(""), blocks: [para(...urlBatch(140, "v"))] }),
    /1 MB/,
  );
});

// #96 quiet reactions: no participation, edit revision or read advancement.
test("each reaction keeps its identity and never marks a Post read", async () => {
  const { env, admin: orgAdmin, member } = await pair();
  const id = (await home(env, member)).me.id;
  const post = await publish(env, orgAdmin, opening("色样"));
  const symbol = "👀";
  const reaction = { id: post.entry, symbol, active: true };
  await Promise.all([react(env, member, reaction), react(env, member, reaction)]);
  const view = () => readPost(env, orgAdmin, { id: post.post });
  assert.deepEqual(
    (await view()).reactions.map((r) => [r.member, r.symbol]),
    [[id, symbol]],
  );
  assert.equal((await history(env, member, { id: post.entry })).versions.length, 1);
  assert.equal((await activity(env, member)).ambient.length, 1);
  assert.deepEqual((await activity(env, orgAdmin)).direct, []);
  await react(env, member, { ...reaction, active: false });
  assert.deepEqual((await view()).reactions, []);
  await assert.rejects(react(env, member, { ...reaction, symbol: "🦊" }));
});

// ADR 0017 and 0018. Locks freeze writing but not pin changes.
test("locking freezes all contributions but allows explicit pinning and unlocking", async () => {
  const { env, admin: orgAdmin, member: writer } = await pair();
  const check = { ...prose(""), data: [{ kind: "check", text: "拍照", checked: false }] };
  const head = await publish(env, writer, { ...opening(""), blocks: [check] });
  const id = head.post;
  const edit = {
    id: head.entry,
    version: 1,
    blocks: [{ ...check, data: [{ kind: "check", text: "拍照", checked: true }] }],
  };
  await assert.rejects(lock(env, writer, { id, locked: true }));
  await lock(env, orgAdmin, { id, locked: true, reason: "保留记录" });
  await assert.rejects(revise(env, writer, edit), /锁定/);
  await assert.rejects(publish(env, writer, { ...opening("晚到"), post: id }), /锁定/);
  await assert.rejects(react(env, writer, { id: head.entry, symbol: "❤", active: true }), /锁定/);
  await pin(env, orgAdmin, { id, pinned: true });
  assert.ok((await posts(env, writer, { space: "commons" }))[0].pinned);
  await lock(env, orgAdmin, { id, locked: false });
  await revise(env, writer, edit);
  assert.deepEqual(
    (await activity(env, writer)).notices.map((row) => row.kind),
    ["unlock", "lock"],
  );
});

// #96. Pin order is independent of the order for regular Posts.
test("three pins stay in pin order until an explicit unpin", async () => {
  const { env, admin: orgAdmin } = await org();
  const ids: string[] = [];
  for (const item of ["甲", "乙", "丙", "丁", "戊"])
    ids.push((await publish(env, orgAdmin, opening(item))).post);
  for (const i of [1, 0, 2]) await pin(env, orgAdmin, { id: ids[i], pinned: true });
  await assert.rejects(pin(env, orgAdmin, { id: ids[3], pinned: true }), /取消置顶/);
  await publish(env, orgAdmin, { ...opening("补充"), post: ids[3] });
  const order = async (by: "created" | "activity") =>
    (await posts(env, orgAdmin, { space: "commons", order: by })).map((p) => p.summary);
  assert.deepEqual(await order("created"), ["乙", "甲", "丙", "戊", "丁"]);
  assert.deepEqual(await order("activity"), ["乙", "甲", "丙", "丁", "戊"]);
  await pin(env, orgAdmin, { id: ids[0], pinned: false });
  await pin(env, orgAdmin, { id: ids[3], pinned: true });
  assert.deepEqual(await order("created"), ["乙", "丙", "丁", "戊", "甲"]);
});

// #107: 30 replies per cursor, opening independent, authorize each page.
test("a grouped page ends mid-chain and its cursor cannot outlive membership", async () => {
  const { env, admin: orgAdmin, member: reader } = await pair();
  const member = (await home(env, reader)).me.id;
  const room = await createSpace(env, orgAdmin, { name: "拼版", private: true });
  await membership(env, orgAdmin, { ...room, member, add: true });
  const head = await publish(env, orgAdmin, opening("目录", room.id));
  const root = await publish(env, orgAdmin, { ...opening("主线", room.id), post: head.post });
  const child = async (i: number) =>
    publish(env, orgAdmin, {
      ...opening(`校样 ${i}`, room.id),
      post: head.post,
      replyTo: root.entry,
    });
  for (let i = 3; i <= 34; i++) await child(i);
  const end = await child(35);
  const query = { id: head.post, order: "grouped" as const };
  const first = await readPost(env, reader, query);
  assert.equal(first.replies.length, 30);
  assert.equal(first.opening.summary, "目录");
  assert.ok(first.next);
  assert.equal(first.replies.at(-1)?.seq, 31);
  const next = { ...query, cursor: first.next };
  const second = await readPost(env, reader, next);
  assert.deepEqual(
    second.replies.map((r) => r.seq),
    [32, 33, 34, 35],
  );
  assert.equal(second.targets[root.entry].seq, 2);
  assert.ok(second.previous);
  assert.equal(
    (await readPost(env, reader, { ...query, cursor: second.previous })).replies[0].seq,
    2,
  );
  await assert.rejects(readPost(env, reader, { ...next, order: "oldest" }));
  const deep = await readPost(env, reader, { ...query, target: end.entry });
  assert.equal(deep.replies.at(-1)?.seq, 35);
  await membership(env, orgAdmin, { ...room, member, add: false });
  await assert.rejects(readPost(env, reader, next), /此内容不可用/);
});

// #102. My Posts is a list of authored Posts in presently readable Spaces.
test("My Posts excludes lost access and replies while retaining readable archives", async () => {
  const { env, admin: orgAdmin, member: writer } = await pair();
  const room = await createSpace(env, orgAdmin, { name: "取景", private: true });
  const member = (await home(env, writer)).me.id;
  await membership(env, orgAdmin, { ...room, member, add: true });
  const archived = await createSpace(env, orgAdmin, { name: "项目" });
  const their = await publish(env, orgAdmin, opening("讨论"));
  await publish(env, writer, { ...opening("好的"), post: their.post });
  await publish(env, writer, opening("成稿", archived.id));
  await archive(env, orgAdmin, { ...archived, archive: true });
  await publish(env, writer, opening("方案", room.id));
  const mine = async () => (await myPosts(env, writer)).map((post) => post.summary);
  assert.deepEqual(await mine(), ["方案", "成稿"]);
  await membership(env, orgAdmin, { ...room, member, add: false });
  assert.deepEqual(await mine(), ["成稿"]);
});

// ADR 0013. An opaque Reference in an open Post never grants access to the source Space.
test("Drive links resolve live across moves and an unavailable sibling survives a prose edit", async () => {
  const { env, admin: orgAdmin, member: peer } = await pair();
  const room = await createSpace(env, orgAdmin, { name: "未发布", private: true });
  const a = await folder(env, orgAdmin, { space: room.id, name: "原样" });
  const b = await folder(env, orgAdmin, { space: room.id, name: "收纳" });
  const ref = referenceBlock(a.id, "folder");
  const change = { ...room, member: (await home(env, peer)).me.id };
  await assert.rejects(publish(env, peer, { ...opening(""), blocks: [ref] }));
  await membership(env, orgAdmin, { ...change, add: true });
  const target = await publish(env, peer, { ...opening(""), blocks: [ref] });
  const read = () => readPost(env, peer, { id: target.post });
  assert.equal((await read()).links[a.id].name, "原样");
  await organize(env, orgAdmin, { id: a.id, version: 1, parent: b.id, name: "新样" });
  assert.equal((await read()).links[a.id].name, "新样");
  await membership(env, orgAdmin, { ...change, add: false });
  await revise(env, peer, { id: target.entry, version: 1, blocks: [prose("更新"), ref] });
  assert.doesNotMatch(JSON.stringify(await read()), /原样|新样|未发布|收纳/);
  await membership(env, orgAdmin, { ...change, add: true });
  assert.equal((await read()).links[a.id].parent, b.id);
});

// #96 and #107. A completed draft attachment is claimable only once by its uploader.
test("an attachment-only Post claims the completed upload without creating a Drive File", async (t) => {
  const { env, admin: orgAdmin, member: writer } = await pair();
  google(t);
  const input = { ...upload("展签.png", png), kind: "attachment" as const };
  const draft = await begin(env, writer, input);
  const make = (handle: string) => ({ ...opening(""), blocks: [attachmentBlock(handle)] });
  await assert.rejects(publish(env, writer, make(draft.id)));
  const request = new Request(`${env.ORIGIN}/upload/${input.id}`, {
    method: "PUT",
    headers: { "Content-Range": `bytes 0-${png.length - 1}/${png.length}` },
    body: png,
  });
  const completed = await chunk(env, writer, input.id, request);
  assert.ok(completed.handle);
  const post = make(completed.handle);
  await assert.rejects(publish(env, orgAdmin, post));
  const head = await publish(env, writer, post);
  assert.equal((await publish(env, writer, post)).post, head.post);
  await assert.rejects(publish(env, writer, make(completed.handle)));
  const read = await readPost(env, orgAdmin, { id: head.post });
  assert.equal(read.assets[completed.handle].name, "展签.png");
  assert.equal(read.assets[completed.handle].mime, "image/png");
  assert.deepEqual((await drive(env, writer, { space: "commons" })).items, []);
  await revise(env, writer, { id: head.entry, version: 1, blocks: [prose("改用文字")] });
  assert.equal(
    (await history(env, orgAdmin, { id: head.entry })).assets[completed.handle].name,
    "展签.png",
  );
});

test("mixed old and new photos keep the author's order and first filename", async (t) => {
  const { env, admin: author } = await org();
  google(t);
  const photo = async (name: string) =>
    attachmentBlock((await sendUpload(env, author, name, png, { kind: "attachment" })).handle);
  const a = await photo("晨光.png");
  const b = await photo("晚霞.png");
  const { entry, post } = await publish(env, author, { ...opening(""), blocks: [b, a] });
  const read = () => readPost(env, author, { id: post });
  assert.equal((await read()).opening.summary, "晚霞.png");

  const c = await photo("正午.png");
  const blocks = [a, c, b];
  const edit = { id: entry, version: 1, blocks };
  await assert.rejects(
    revise(env, author, { ...edit, blocks: [...blocks, attachmentBlock(crypto.randomUUID())] }),
    { status: 404 },
  );
  await revise(env, author, edit);
  const page = await read();
  assert.equal(page.opening.summary, "晨光.png");
  assert.deepEqual(page.opening.blocks, blocks);
  assert.equal(page.assets[c.data.handle].name, "正午.png");
});

test("losing one draft to another Entry before commit leaves the whole revision untouched", async (t) => {
  const { env, admin: author } = await org();
  google(t);
  const photo = async (name: string) =>
    attachmentBlock((await sendUpload(env, author, name, png, { kind: "attachment" })).handle);
  const shared = await photo("合影.png");
  const spare = await photo("左.png");
  const winner = await publish(env, author, opening("甲"));
  const loser = await publish(env, author, opening("乙"));
  const winningBlocks = [await photo("右.png"), shared];
  let batches = 0;
  const delayed = {
    ...env,
    DB: new Proxy(env.DB, {
      get(db, key, receiver) {
        if (key !== "batch") return Reflect.get(db, key, receiver);
        return async (statements: D1PreparedStatement[]) => {
          // The first batch loads the Space. Interleave the other edit just before commit.
          if (++batches === 2) {
            await revise(env, author, { id: winner.entry, version: 1, blocks: winningBlocks });
          }
          return db.batch(statements);
        };
      },
    }),
  };
  await assert.rejects(
    revise(delayed, author, { id: loser.entry, version: 1, blocks: [spare, shared] }),
    { status: 404 },
  );
  assert.equal((await history(env, author, { id: loser.entry })).versions.length, 1);
  const page = await readPost(env, author, { id: winner.post });
  assert.deepEqual(page.opening.blocks, winningBlocks);
  assert.deepEqual(
    winningBlocks.map((b) => page.assets[b.data.handle].name),
    ["右.png", "合影.png"],
  );
  await publish(env, author, { ...opening(""), blocks: [spare] });
});

// #102. The first Entry never appears as a row or contributes to the Gallery count.
test("Gallery counts and Table filters span all visible replies and re-evaluate live links", async (t) => {
  const { env, admin: orgAdmin, member: reader } = await pair();
  google(t);
  const source = await createSpace(env, orgAdmin, { name: "内部取景", private: true });
  const change = { ...source, member: (await home(env, reader)).me.id };
  await membership(env, orgAdmin, { ...change, add: true });
  const image = await stored(env, orgAdmin, "北门窗景.png", png, source.id);
  const ref = () => referenceBlock(image.file);
  const head = await publish(env, orgAdmin, { ...opening(""), blocks: [ref()] });
  for (let i = 2; i <= 31; i++)
    await publish(env, orgAdmin, { ...opening(`纯文字 ${i}`), post: head.post });
  await publish(env, orgAdmin, { ...opening(""), blocks: [ref()], post: head.post });
  const query = { id: head.post, view: "gallery" as const };
  const gallery = await readPost(env, reader, query);
  assert.deepEqual(
    gallery.replies.map((row) => row.seq),
    [32],
  );
  assert.equal(gallery.withoutImages, 30);
  const table = { id: head.post, view: "table" as const };
  const all = await readPost(env, reader, table);
  assert.ok(all.next);
  assert.equal(all.replies.length, 30);
  await assert.rejects(readPost(env, reader, { ...table, cursor: all.next, filter: "北门" }));
  await assert.rejects(readPost(env, reader, { ...query, cursor: all.next }));
  const filter = { ...table, filter: "北门" };
  assert.deepEqual(
    (await readPost(env, reader, filter)).replies.map((row) => row.seq),
    [32],
  );
  await membership(env, orgAdmin, { ...change, add: false });
  assert.deepEqual((await readPost(env, reader, filter)).replies, []);
  const hidden = await readPost(env, reader, query);
  assert.equal(hidden.withoutImages, 31);
  assert.deepEqual(hidden.replies, []);
  assert.doesNotMatch(JSON.stringify(hidden), /北门窗景|内部取景/);
});

// #102. Table uses the authorized first line, while stored plain text contains no foreign metadata.
test("a Table sentence resolves its visible citation and mention and filters on the same values", async () => {
  const source = await site();
  const { env, messages } = source;
  const lead = await bootstrap(env, messages);
  const author = await colleague(source, lead);
  const member = (await home(env, author)).me.id;
  const { post } = await publish(env, lead, opening("打样"));
  const second = await publish(env, author, { ...opening("有两个方案"), post });
  await publish(env, lead, {
    ...opening(""),
    post,
    blocks: [
      {
        ...prose(""),
        data: [
          {
            kind: "paragraph",
            content: [
              { kind: "text", text: "请 " },
              { kind: "mention", member },
              { kind: "text", text: " 再看 " },
              { kind: "citation", entry: second.entry },
              { kind: "text", text: "。" },
            ],
          },
        ],
      },
    ],
  });
  const read = async (filter = "") =>
    (await readPost(env, lead, { id: post, view: "table", filter })).replies;
  assert.equal((await read())[1].summary, "请 @李澄 再看 #2。");
  assert.deepEqual(
    (await read("再看 #2")).map((row) => row.seq),
    [3],
  );
  await erase(env, author, { kind: "entry", id: second.entry, fromTrash: false, confirm: true });
  assert.equal((await read())[0].summary, "请 @李澄 再看 此内容不可用。");
  assert.deepEqual(await read("再看 #2"), []);
});

// #107. A delayed request can arrive after the author erased the original submission.
test("retrying a purged submission cannot publish it again", async () => {
  const { env, admin: author } = await org();
  const draft = opening("废弃版");
  const head = await publish(env, author, draft);
  const followup = { ...opening("号码误植"), post: head.post };
  const reply = await publish(env, author, followup);
  await erase(env, author, { kind: "entry", id: reply.entry, confirm: true, fromTrash: false });
  await assert.rejects(publish(env, author, followup));
  assert.equal((await readPost(env, author, { id: head.post })).replies.length, 0);
  await erase(env, author, { kind: "post", id: head.post, confirm: true, fromTrash: false });
  await assert.rejects(publish(env, author, draft));
  assert.deepEqual(await posts(env, author, { space: "commons" }), []);
});

// #107: a lost response does not authorize treating a new submission as the old one.
test("reusing a successful submission with a new draft cannot acknowledge unseen changes", async () => {
  const { env, admin: author } = await org();
  const initial = opening("第一次提交");
  const created = await publish(env, author, initial);
  const newer = { ...initial, blocks: [prose("尚未送达的新稿")] };
  await assert.rejects(publish(env, author, newer), /已发布.*草稿/);
  assert.deepEqual(await publish(env, author, initial), created);
  const current = await posts(env, author, { space: "commons" });
  assert.deepEqual(
    current.map((row) => row.summary),
    ["第一次提交"],
  );
});

// #107 story 23: identify an attachment-only opening without inventing a title.
// Earlier versions stay readable in history, never as a live preview.
test("untitled photos keep their own labels and only current previews", async (t) => {
  const { env, admin: me, member: peer } = await pair();
  google(t);
  const put = async (name: string) => {
    const { handle } = await sendUpload(env, me, name, png, { kind: "attachment" });
    const entry = await publish(env, me, { ...opening(""), blocks: [attachmentBlock(handle)] });
    return { ...entry, handle };
  };
  const a = await put("渡口.png");
  const b = await put("早市.png");
  const list = () => posts(env, peer, { space: "commons" });
  for (const rows of [await list(), await myPosts(env, me)]) {
    assert.deepEqual(
      rows.map((p) => [p.title, p.summary, p.photo?.id]),
      [
        ["", "早市.png", b.handle],
        ["", "渡口.png", a.handle],
      ],
    );
  }
  await revise(env, me, { id: a.entry, version: 1, blocks: [prose("改用文字")] });
  const currentList = await list();
  const revised = currentList.find((p) => p.id === a.post);
  assert.ok(revised, "The revised Post must remain in the list");
  assert.equal(revised.summary, "改用文字");
  assert.equal(revised.photo, undefined);
  assert.doesNotMatch(JSON.stringify(currentList), /渡口\.png/);
});

// #107: placeholders aren't authored words. The same literal in prose remains searchable.
test("Table cannot match an unavailable reference by its generic label", async () => {
  const { env, admin: owner, member: reader } = await pair();
  const room = await createSpace(env, owner, { name: "未发布", private: true });
  const change = { id: room.id, member: (await home(env, reader)).me.id };
  await membership(env, owner, { ...change, add: true });
  const item = await folder(env, owner, { space: room.id, name: "校样" });
  const head = await publish(env, owner, opening("对照"));
  await publish(env, owner, {
    ...opening(""),
    post: head.post,
    blocks: [referenceBlock(item.id, "folder")],
  });
  await publish(env, reader, { ...opening("请补上网盘链接"), post: head.post });
  await membership(env, owner, { ...change, add: false });
  const table = await readPost(env, reader, { id: head.post, view: "table", filter: "网盘链接" });
  assert.deepEqual(
    table.replies.map((row) => row.seq),
    [3],
  );
});

// ADR 0013: a reference-only Post follows its target, including loss of access.
test("a reference-only Post has a per-reader label in lists and activity", async () => {
  const { env, admin: owner, member: peer } = await pair();
  const room = await createSpace(env, owner, { name: "现场", private: true });
  const change = { id: room.id, member: (await home(env, peer)).me.id };
  await membership(env, owner, { ...change, add: true });
  const item = await folder(env, owner, { space: room.id, name: "校样" });
  const head = await publish(env, owner, {
    ...opening(""),
    blocks: [referenceBlock(item.id, "folder")],
  });
  const list = () => posts(env, peer, { space: "commons" });
  assert.equal((await list())[0].summary, "校样");
  await organize(env, owner, { id: item.id, version: 1, name: "校样二版" });
  assert.equal((await myPosts(env, owner))[0].summary, "校样二版");
  assert.equal((await activity(env, peer)).previews[head.entry], "校样二版");
  await membership(env, owner, { ...change, add: false });
  assert.equal((await list())[0].summary, "此内容不可用");
  assert.doesNotMatch(JSON.stringify(await activity(env, peer)), /校样|现场/);
});

// #107: live public bylines disambiguate duplicate titles, even after a profile change.
test("a Space distinguishes same-titled Posts by their authors' current names", async () => {
  const setup = await org();
  const { env, admin: me } = setup;
  const first = await colleague(setup, me, "wang@example.org", "王晓");
  const second = await colleague(setup, me, "xu@example.org", "徐川");
  const add = (member: string) => publish(env, member, { ...opening("六点"), title: "南岸" });
  await add(first);
  await add(second);
  const profile = (await home(env, first)).me;
  await editProfile(env, first, {
    profileVersion: profile.profileVersion,
    displayName: "晓晓",
    bio: "",
    contacts: "",
  });
  const rows = await posts(env, me, { space: "commons" });
  assert.deepEqual(
    rows.map((row) => row.author),
    ["徐川", "晓晓"],
  );
  assert.doesNotMatch(JSON.stringify(rows), /@example|王晓/);
});

// #107: citation previews must follow the same live target as the reader's list.
test("a reader sees the same link excerpt across choosing and reading citations", async () => {
  const { env, admin: owner, member: reader } = await pair();
  const room = await createSpace(env, owner, { name: "未公开", private: true });
  const person = { id: room.id, member: (await home(env, reader)).me.id };
  await membership(env, owner, { ...person, add: true });
  const item = await folder(env, owner, { space: room.id, name: "小厅" });
  const head = await publish(env, owner, {
    ...opening(""),
    blocks: [referenceBlock(item.id, "folder")],
  });
  await publish(env, owner, {
    ...opening(""),
    post: head.post,
    blocks: [
      {
        ...prose(""),
        data: [{ kind: "paragraph", content: [{ kind: "citation", entry: head.entry }] }],
      },
    ],
  });
  const check = async (expected: string) => {
    const choices = await citations(env, reader, { id: head.post });
    const reading = await readPost(env, reader, { id: head.post });
    assert.equal(choices[0].summary, expected);
    assert.equal(reading.targets[head.entry].summary, expected);
    assert.equal(reading.opening.summary, expected);
  };
  await check("小厅");
  await organize(env, owner, { id: item.id, name: "楼上小厅", version: 1 });
  await check("楼上小厅");
  await membership(env, owner, { ...person, add: false });
  await check("此内容不可用");
});

// #107: a live first line must retain both the text and the current mention.
test("labels keep the wording around a mention in lists, activity and citations", async () => {
  const setup = await org();
  const { env, admin: me } = setup;
  const peer = await colleague(setup, me, "other@example.org", "连青");
  const person = (await home(env, peer)).me;
  const head = await publish(env, me, {
    ...opening(""),
    blocks: [
      {
        ...prose(""),
        data: [
          {
            kind: "paragraph",
            content: [
              { kind: "mention", member: person.id },
              { kind: "text", text: " 先听江面那段" },
            ],
          },
        ],
      },
    ],
  });
  await publish(env, peer, {
    ...opening(""),
    post: head.post,
    blocks: [
      {
        ...prose(""),
        data: [{ kind: "paragraph", content: [{ kind: "citation", entry: head.entry }] }],
      },
    ],
  });
  await editProfile(env, peer, {
    profileVersion: person.profileVersion,
    displayName: "小青",
    bio: "",
    contacts: "",
  });
  const expected = "@小青 先听江面那段";
  assert.equal((await posts(env, peer, { space: "commons" }))[0].summary, expected);
  assert.equal((await myPosts(env, me))[0].summary, expected);
  assert.equal((await citations(env, peer, { id: head.post }))[0].summary, expected);
  const reading = await readPost(env, me, { id: head.post });
  assert.equal(reading.targets[head.entry].summary, expected);
  assert.equal(reading.opening.summary, expected);
  assert.equal((await activity(env, me)).subjects[head.post], expected);
});

// #107: active order reflects live replies. Published order still follows the opening.
test("active order uses the visible reply time and forgets a removed reply", async (t) => {
  const start = Date.UTC(2027, 2, 8, 7);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const { env, admin: owner } = await org();
  const a = await publish(env, owner, opening("沿岸的声音"));
  t.mock.timers.tick(60_000);
  const b = await publish(env, owner, opening("周末选片"));
  t.mock.timers.tick(60_000);
  const last = await publish(env, owner, { ...opening("补一段水声"), post: a.post });
  const list = () => posts(env, owner, { space: "commons" });
  const visible = await list();
  assert.deepEqual(
    visible.map((row) => row.id),
    [a.post, b.post],
  );
  assert.equal(visible[0].lastReply, start + 120_000);
  assert.equal(visible[0].created, start);
  assert.deepEqual(
    (await posts(env, owner, { space: "commons", order: "created" })).map((row) => row.id),
    [b.post, a.post],
  );
  await erase(env, owner, { kind: "entry", id: last.entry, fromTrash: false, confirm: true });
  const remaining = await list();
  assert.deepEqual(
    remaining.map((row) => row.id),
    [b.post, a.post],
  );
  assert.equal(remaining[1].lastReply, null);
});
