import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { folder, organize } from "../../src/drive.ts";
import { deactivate, forceSignOut } from "../../src/members.ts";
import { lock, publish, react } from "../../src/posts.ts";
import { archive, createSpace, manager, membership } from "../../src/spaces.ts";
import { erase, eraseItem, restore, trash } from "../../src/trash.ts";
import { opening } from "../post-data.ts";
import { app, google, png, stored, upload } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, colorsAt, session, visit } from "./browser.ts";

// #107 private removal, case 3. Test the visible page and the draft after readmission.
// The delivery decision sets a 30 s foreground freshness budget. Playwright advances browser time.
test("revocation dismisses an open dialog and erases names, content and the local draft", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const guest = await colleague(setup, lead);
  const room = await createSpace(env, lead, { name: "私密打样室", private: true });
  const change = { ...room, member: (await home(env, guest)).me.id };
  await membership(env, lead, { ...change, add: true });
  const entry = await publish(env, lead, opening("春季联名", room.id));
  await session(page, env.ORIGIN, guest);
  await page.clock.install();
  const url = `${env.ORIGIN}/s/${room.id}?post=${entry.post}`;
  await page.goto(url);
  const reply = page.getByRole("button", { name: "写回复" });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await reply.click();
  await editor.fill("不应恢复的草稿");
  await page.getByRole("button", { name: /提及成员/ }).click();
  await page.getByRole("dialog").waitFor();
  await page.clock.fastForward(1000);
  await membership(env, lead, { ...change, add: false });
  await page.clock.fastForward(30000);
  await page.getByText("此内容不可用", { exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /春季联名|私密打样室|不应恢复/);
  assert.doesNotMatch(await page.title(), /春季联名|私密打样室/);
  await capture(page, "lost-access");
  await membership(env, lead, { ...change, add: true });
  await page.goto(url);
  await reply.click();
  assert.doesNotMatch(await editor.innerText(), /不应恢复/);
});

// #107. A session can end on another device while a protected draft is open.
test("force sign-out removes protected UI on the next request, including history", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const peer = await colleague(setup, orgAdmin);
  await session(page, env.ORIGIN, peer);
  await page.goto(env.ORIGIN);
  await page.getByRole("link", { name: "成员", exact: true }).click();
  await page.getByRole("link", { name: "广场", exact: true }).click();
  await page.getByRole("button", { name: "发新帖" }).click();
  const draft = page.getByRole("textbox", { name: "正文", exact: true });
  await draft.fill("待发布的小样");
  await forceSignOut(env, orgAdmin, { id: (await home(env, peer)).me.id });
  await page.getByRole("button", { name: "发布帖子" }).click();
  const login = page.getByRole("heading", { name: "邮箱验证码登录" });
  await login.waitFor();
  await page.goBack();
  await login.waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /待发布|李澄|李文/);
});

// #104. A new reply does not move the page or advance it until the reader requests the jump.
test("a quiet update preserves the reading position and jumps only on demand", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const reader = await bootstrap(env, messages);
  const author = await colleague(setup, reader);
  const head = await publish(env, reader, opening("积累素材"));
  const add = (text: string) => publish(env, author, { ...opening(text), post: head.post });
  for (let n = 0; n < 12; n++) await add(`画面 ${n}${"。远处的门廊里有一把椅子。".repeat(9)}`);
  await session(page, env.ORIGIN, reader);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const middle = page.getByRole("article").filter({ hasText: "画面 6。" });
  await middle.focus();
  const top = await middle.evaluate((el) => el.getBoundingClientRect().top);
  await add("新发现");
  await page.clock.fastForward(30000);
  const cue = page.getByRole("button", { name: "有 1 条新回复 · 点击查看" });
  await cue.waitFor();
  assert.equal(await middle.evaluate((el) => el.getBoundingClientRect().top), top);
  assert.ok(await middle.evaluate((el) => el === document.activeElement));
  assert.equal(await page.getByText("新发现").count(), 0);
  await capture(page, "quiet-update");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  await cue.click();
  const item = page.locator("article:focus").filter({ hasText: "新发现" });
  await item.waitFor();
  // #107: reduced motion keeps both the static left line and selection tint.
  const colors = await colorsAt(item, -16, 20);
  assert.ok(
    colors.some(([r, g, b]) => r === 25 && g === 71 && b === 181),
    JSON.stringify(colors),
  );
  assert.ok(
    colors.some((rgb) => rgb.every((v, i) => Math.abs(v - [237, 241, 250][i]) <= 1)),
    JSON.stringify(colors),
  );
});

// #107. Freeze in place without discarding an in-progress reply.
test("a draft remains copyable while a lock prevents submission", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const peer = await colleague(setup, orgAdmin);
  const head = await publish(env, orgAdmin, opening("安排"));
  await session(page, env.ORIGIN, peer);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "写回复" }).click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("上午十点到北门。");
  await lock(env, orgAdmin, { id: head.post, locked: true });
  await page.clock.fastForward(30000);
  const copy = page.getByRole("button", { name: "复制草稿" });
  await copy.waitFor();
  assert.equal(await page.getByRole("button", { name: "发送回复" }).count(), 0);
  await copy.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "上午十点到北门。");
  await capture(page, "mobile-frozen");
});

// #103, #104 and #107. Keep the top bar synchronized after on-demand clearing.
test("the mobile activity badge clears when the Member marks a thread read", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const lead = await bootstrap(env, messages);
  const guest = await colleague(setup, lead);
  await publish(env, lead, opening("明天下午三点集合"));
  await session(page, env.ORIGIN, guest);
  await page.goto(env.ORIGIN);
  const link = page.getByRole("link", { name: /动态/ });
  await link.getByText("1", { exact: true }).waitFor();
  await capture(page, "mobile-badge");
  await link.click();
  await page.getByRole("button", { name: "标为已读" }).click();
  await page.getByText("没有未读内容。").waitFor();
  await link.getByText("1", { exact: true }).waitFor({ state: "detached" });
  assert.equal((await link.innerText()).trim(), "动态");
});

// #107. Delay only delivery of a genuine cold read, without fabricating its result.
// https://playwright.dev/docs/clock
test("a cold Post waits 180 ms for a skeleton and replaces it with the authorized reading", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const heading = await publish(env, owner, { ...opening("先看这段"), title: "照片安排" });
  await session(page, env.ORIGIN, owner);
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 10000);
  const held = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route("**/api/readPost", async (route) => {
    held.resolve();
    await deliver.promise;
    await route.continue();
  });
  await page.goto(`${env.ORIGIN}/?post=${heading.post}`);
  // Keep time frozen while the request crosses the browser process boundary.
  await held.promise;
  const placeholder = page.getByRole("status", { name: "正在加载帖子" });
  try {
    await page.clock.runFor(179);
    assert.equal(await placeholder.count(), 0);
    await page.clock.runFor(1);
    assert.equal(await placeholder.count(), 1);
    await capture(page, "reading-placeholder");
  } finally {
    deliver.resolve();
    await page.clock.resume();
  }
  await page.getByRole("heading", { name: "照片安排" }).waitFor();
  assert.equal(await placeholder.count(), 0);
});

// #107. Only a cold list needs placeholder geometry.
test("the slow list indicates a cold load and retains its rows on reordering", async (t) => {
  const { page, env, messages } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  await publish(env, orgAdmin, opening("集合地点"));
  await session(page, env.ORIGIN, orgAdmin);
  await page.clock.install();
  let unblock = Promise.withResolvers<void>();
  let started = Promise.withResolvers<void>();
  await page.route("**/api/posts", async (route) => {
    started.resolve();
    await unblock.promise;
    await route.continue();
  });
  const loader = page.getByRole("status", { name: "正在加载列表" });
  const row = page.getByRole("link", { name: /集合地点/ });
  await page.goto(env.ORIGIN);
  try {
    await loader.waitFor();
  } finally {
    unblock.resolve();
  }
  await row.waitFor();
  unblock = Promise.withResolvers<void>();
  started = Promise.withResolvers<void>();
  try {
    await page.getByRole("button", { name: "帖子排列" }).click();
    await page.getByRole("button", { name: "最新发布" }).click();
    await started.promise;
    await page.clock.fastForward(500);
    assert.ok(await row.isVisible());
    assert.equal(await loader.count(), 0);
  } finally {
    unblock.resolve();
  }
});

// #107. Retain drafts on lock, discard them on access loss even if the Space stays open.
test("removing the open Post closes overlays and discards its draft even after restoration", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const guest = await colleague(setup, orgAdmin);
  const head = await publish(env, orgAdmin, { ...opening("第一版"), title: "策划草图" });
  await session(page, env.ORIGIN, guest);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const reply = page.getByRole("button", { name: "写回复" });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await reply.click();
  await editor.fill("过期待发内容");
  await page.getByRole("button", { name: /提及成员/ }).click();
  await page.getByRole("dialog").waitFor();
  await page.clock.fastForward(1000);
  const receipt = await trash(env, orgAdmin, { kind: "post", id: head.post });
  await page.clock.fastForward(30000);
  await page.getByText("此内容不可用", { exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /策划草图|第一版|过期待发/);
  await restore(env, orgAdmin, { ...receipt, id: head.post });
  await page.reload();
  await reply.click();
  assert.equal((await editor.innerText()).trim(), "");
});

// #107. Revalidate a stale photo without revealing newly arrived replies.
test("a purged reply disappears from the open lightbox while the new reply stays behind its cue", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const guest = await colleague(setup, orgAdmin);
  const head = await publish(env, orgAdmin, opening("场地照片"));
  google(t);
  const client = app(env, orgAdmin);
  const add = async (name: string) => {
    const data = { ...upload(name, png), post: head.post, kind: "attachment" };
    await client.post("begin", data);
    const { handle } = await (await client.put(data.id, "bytes 0-67/68", png)).json<{
      handle: string;
    }>();
    return publish(env, orgAdmin, {
      ...opening(""),
      post: head.post,
      blocks: [
        {
          type: "attachment",
          id: crypto.randomUUID(),
          schemaVersion: 1,
          data: { handle, caption: name },
        },
      ],
    });
  };
  const initial = await add("旧角度.png");
  await session(page, env.ORIGIN, guest);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}&view=gallery`);
  await page.getByRole("button", { name: "预览旧角度.png" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await erase(env, orgAdmin, { kind: "entry", id: initial.entry, fromTrash: false, confirm: true });
  await add("新角度.png");
  await page.clock.fastForward(30000);
  await page.getByRole("button", { name: "有 1 条新回复 · 点击查看" }).waitFor();
  await dialog.waitFor({ state: "detached" });
  assert.doesNotMatch(await page.locator("body").innerText(), /旧角度|新角度/);
  await page.getByRole("button", { name: "有 1 条新回复 · 点击查看" }).click();
  await page.getByRole("button", { name: "预览新角度.png" }).waitFor();
});

// #107. A Reference contains no durable presentation data of its own.
test("an open discussion follows a Drive rename and removes a revoked link label", async (t) => {
  const { env, page, messages } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  google(t);
  const { file } = await stored(env, orgAdmin, "待选.png", png);
  const head = await publish(env, orgAdmin, {
    ...opening(""),
    blocks: [
      {
        type: "reference",
        schemaVersion: 1,
        id: crypto.randomUUID(),
        data: { kind: "file", target: file },
      },
    ],
  });
  await session(page, env.ORIGIN, orgAdmin);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("link", { name: "待选.png" }).waitFor();
  const moved = await organize(env, orgAdmin, { id: file, version: 1, name: "选中.png" });
  await page.clock.fastForward(30000);
  await page.getByRole("link", { name: "选中.png" }).waitFor();
  await eraseItem(env, orgAdmin, { ...moved, fromTrash: false, confirm: true });
  await page.clock.fastForward(30000);
  await page.getByText("此内容不可用", { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /待选|选中/);
});

// #107. Restore the reading position after an actual document navigation, not just a view switch.
test("Back from a Drive folder restores the mobile discussion's reading position", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const orgAdmin = await bootstrap(env, messages);
  const { post } = await publish(env, orgAdmin, opening("展陈清单"));
  const dir = await folder(env, orgAdmin, { space: "commons", name: "参考资料" });
  const add = () =>
    publish(env, orgAdmin, { ...opening("把照片贴到板上，再后退三步看看。".repeat(8)), post });
  for (let i = 0; i < 5; i++) await add();
  await publish(env, orgAdmin, {
    ...opening(""),
    post,
    blocks: [
      {
        type: "reference",
        schemaVersion: 1,
        id: crypto.randomUUID(),
        data: { kind: "folder", target: dir.id },
      },
    ],
  });
  for (let i = 0; i < 5; i++) await add();
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const target = page.getByRole("link", { name: "参考资料" });
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const prior = await target.evaluate((el) => el.getBoundingClientRect().top);
  await target.tap();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("参考资料").waitFor();
  await page.goBack();
  await target.waitFor();
  const top = await target.evaluate((el) => el.getBoundingClientRect().top);
  assert.ok(Math.abs(top - prior) < 2, `Expected top ${prior}, saw ${top}`);
});

// #107. Losing one file must clear its open preview even when the Space stays readable.
test("a removed Drive image clears the preview without switching to its neighbor", async (t) => {
  const { env, page, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  google(t);
  const selected = await stored(env, lead, "原始布展图.png", png);
  await stored(env, lead, "公示版.png", png);
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const other = page.getByRole("button", { name: "预览公示版.png" });
  await page.getByRole("button", { name: "预览原始布展图.png" }).click();
  const preview = page.getByRole("dialog");
  await preview.getByRole("img", { name: "原始布展图.png" }).waitFor();
  await eraseItem(env, lead, { id: selected.file, version: 1, confirm: true, fromTrash: false });
  await page.clock.fastForward(30000);
  await preview.waitFor({ state: "detached", timeout: 4000 });
  assert.doesNotMatch(await page.locator("body").innerText(), /原始布展图/);
  await other.click();
  await preview.getByRole("img", { name: "公示版.png" }).waitFor();
});

// #104. Keep the image the reader moved to, even when the list gets shorter.
test("a lightbox keeps the selected photo when an earlier photo disappears", async (t) => {
  const { env, page, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  google(t);
  const first = await stored(env, lead, "1.png", png);
  await stored(env, lead, "2.png", png);
  await stored(env, lead, "3.png", png);
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const before = page.getByRole("button", { name: "预览1.png" });
  await before.click();
  const preview = page.getByRole("dialog");
  await preview.getByRole("button", { name: "下一张" }).click();
  await preview.getByRole("img", { name: "2.png" }).waitFor();
  await eraseItem(env, lead, { id: first.file, version: 1, confirm: true, fromTrash: false });
  await page.clock.fastForward(30000);
  await before.waitFor({ state: "detached" });
  assert.equal(await preview.getByRole("img", { name: "2.png" }).count(), 1);
  await page.keyboard.press("ArrowRight");
  await preview.getByRole("img", { name: "3.png" }).waitFor();
});

// #107. A later intent on another device supersedes a confirmed optimistic reaction.
test("an open Post follows reaction changes on a second device", async (t) => {
  const { env, messages, page } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  const head = await publish(env, orgAdmin, opening("集合地点"));
  await session(page, env.ORIGIN, orgAdmin);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "表情回应" }).click();
  await page.getByRole("button", { name: "👍", exact: true }).click();
  const toggle = page.getByRole("button", { name: /👍.*李文/ });
  await page.getByRole("button", { name: /👍.*李文/, disabled: false }).waitFor();
  const desired = { id: head.entry, symbol: "👍" };
  await react(env, orgAdmin, { ...desired, active: false });
  await page.clock.fastForward(30000);
  await toggle.waitFor({ state: "detached" });
  await react(env, orgAdmin, { ...desired, active: true });
  await page.clock.fastForward(30000);
  await toggle.waitFor();
});

// #107. Deactivation closes an open profile without erasing authorship.
test("an open profile closes on deactivation and the byline keeps the historical name", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const lead = await bootstrap(env, messages);
  const writer = await colleague(setup, lead);
  const person = await home(env, writer);
  const head = await publish(env, writer, opening("校样"));
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "李澄", exact: true }).click();
  const card = page.getByRole("dialog", { name: "成员资料" });
  await card.getByText("李澄", { exact: true }).waitFor();
  await deactivate(env, lead, { id: person.me.id });
  await page.clock.fastForward(30000);
  await card.waitFor({ state: "detached", timeout: 3500 });
  const item = page.getByRole("article");
  await item.getByText("已停用", { exact: true }).waitFor();
  assert.match(await item.innerText(), /李澄/);
  assert.equal(await item.getByRole("button", { name: "李澄" }).count(), 0);
});

// #107. A changed count alone cannot remove a private excerpt from an already open feed.
test("erasure clears the excerpt from the open activity feed", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const lead = await bootstrap(env, messages);
  const reader = await colleague(setup, lead);
  const head = await publish(env, lead, opening("临时计划单"));
  await session(page, env.ORIGIN, reader);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/activity`);
  await page.getByText("临时计划单", { exact: true }).waitFor();
  await erase(env, lead, { kind: "post", id: head.post, fromTrash: false, confirm: true });
  await page.clock.fastForward(30000);
  await page.getByText("没有未读内容。").waitFor({ timeout: 3500 });
  assert.doesNotMatch(await page.locator("body").innerText(), /临时计划单/);
});

// #107. The open confirmation shares the lifetime of the Trash event.
test("purging elsewhere dismisses a stale Trash confirmation and its label", async (t) => {
  const { env, page, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  const head = await publish(env, lead, opening("作废的方案"));
  const target = { kind: "post" as const, id: head.post };
  const receipt = await trash(env, lead, target);
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?tab=manage&trash=1`);
  await page.getByRole("button", { name: "永久删除", exact: true }).click();
  const confirm = page.getByRole("dialog");
  await confirm.getByText(/作废的方案/).waitFor();
  await erase(env, lead, { ...target, ...receipt, fromTrash: true, confirm: true });
  await page.clock.fastForward(30000);
  await confirm.waitFor({ state: "detached", timeout: 3500 });
  await page.getByText("回收站为空。").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /作废的方案/);
});

// #107. Removing stewardship does not remove ordinary access to this open Space.
test("a former Space Manager loses the usage display without losing the overview", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const first = await bootstrap(env, messages);
  const peer = await colleague(setup, first);
  const space = await createSpace(env, first, { name: "展览进度" });
  const assigned = { id: space.id, member: (await home(env, peer)).me.id };
  await manager(env, first, { ...assigned, appoint: true });
  await session(page, env.ORIGIN, peer);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/s/${space.id}?tab=manage`);
  const usage = page.getByText(/已用空间/);
  await usage.waitFor();
  await manager(env, first, { ...assigned, appoint: false });
  await page.clock.fastForward(30000);
  await usage.waitFor({ state: "detached", timeout: 3500 });
  await page.getByRole("heading", { name: "空间概况" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "编辑空间" }).count(), 0);
});

// #107: a running confirmation cannot silently change its action after a refresh.
test("a remote lock dismisses the previous lock confirmation without offering Trash", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const lead = await bootstrap(env, messages);
  const room = await createSpace(env, lead, { name: "校样" });
  const peer = await colleague(setup, lead);
  await manager(env, lead, { ...room, member: (await home(env, peer)).me.id, appoint: true });
  const post = await publish(env, lead, opening("锁定后保留正文", room.id));
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/s/${room.id}?post=${post.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("帖子操作").click();
  await button("锁定帖子").click();
  await button("确认锁定").waitFor();
  await lock(env, peer, { id: post.post, locked: true });
  await page.clock.fastForward(30000);
  await page.getByText(/帖子已锁定，暂时不能回复或编辑/).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await button("帖子操作").click();
  await button("解锁帖子").waitFor();
});

// #107: keep access to one's unsent words after a Space is archived.
test("archiving a Space leaves a new Post draft visible and copyable", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const writer = await colleague(setup, lead);
  const room = await createSpace(env, lead, { name: "已完成的方案" });
  await session(page, env.ORIGIN, writer);
  await page.clock.install();
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.goto(`${env.ORIGIN}/s/${room.id}`);
  await page.getByRole("button", { name: "发新帖" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("标题").fill("展览记录");
  await dialog.getByRole("textbox", { name: "正文", exact: true }).fill("请保留原稿");
  await archive(env, lead, { ...room, archive: true });
  await page.clock.fastForward(30000);
  await page.getByText("已归档", { exact: true }).waitFor();
  assert.equal(await dialog.count(), 1);
  assert.equal(await dialog.getByRole("button", { name: "发布帖子" }).count(), 0);
  await dialog.getByRole("button", { name: "复制草稿" }).click();
  await page.getByRole("button", { name: "已复制", exact: true }).waitFor();
  assert.deepEqual((await page.evaluate(() => navigator.clipboard.readText())).split(/\r?\n/), [
    "展览记录",
    "请保留原稿",
  ]);
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("button", { name: "发新帖" }).count(), 0);
});

// #107: the Space itself remains readable after a steward erases a Post.
test("active Post lists drop erased titles at the foreground check", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const lead = await bootstrap(env, messages);
  const reader = await colleague(setup, lead);
  const { post } = await publish(env, reader, { ...opening("不再可用"), title: "过时的名单" });
  await publish(env, lead, opening("明天见"));
  await session(page, env.ORIGIN, reader);
  await page.clock.install();
  await page.goto(env.ORIGIN);
  const title = page.getByRole("link", { name: /过时的名单/ });
  await title.waitFor();
  await erase(env, lead, { kind: "post", id: post, fromTrash: false, confirm: true });
  await page.clock.fastForward(30000);
  await title.waitFor({ state: "detached" });
  await page.getByRole("link", { name: /明天见/ }).waitFor();
});

// #107 and https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage#exceptions
test("a browser storage denial cannot strand a forced sign-out on a hidden page", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const member = await colleague(setup, lead);
  await publish(env, member, opening("会话内资料"));
  await session(page, env.ORIGIN, member);
  await page.clock.install();
  await page.goto(env.ORIGIN);
  await page.getByText("会话内资料").waitFor();
  await page.evaluate(() => {
    for (const name of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("Storage access denied", "SecurityError");
        },
      });
  });
  await forceSignOut(env, lead, { id: (await home(env, member)).me.id });
  await page.clock.fastForward(30000);
  await page.getByRole("heading", { name: "邮箱验证码登录" }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /会话内资料/);
});

// #107 and https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage#exceptions
test("a storage-restricted reader can still publish with an explicit draft warning", async (t) => {
  const { env, page, messages } = await visit(t);
  const member = await bootstrap(env, messages);
  await session(page, env.ORIGIN, member);
  await page.addInitScript(() => {
    for (const name of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("Storage access denied", "SecurityError");
        },
      });
  });
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "发新帖" }).click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("保留这条回复");
  await page.getByText(/本机无法保存草稿/).waitFor();
  await page.getByRole("button", { name: "发布帖子" }).click();
  await page.getByRole("article").getByText("保留这条回复").waitFor();
});

// #107: losing the selected reply does not revoke the Post or an unrelated draft.
test("removing the deep-linked reply keeps the discussion and an independent draft open", async (t) => {
  const { env, page, messages } = await visit(t);
  const member = await bootstrap(env, messages);
  const { post } = await publish(env, member, opening("查阅往来"));
  const target = await publish(env, member, { ...opening("旧版注释"), post });
  await publish(env, member, { ...opening("可以继续讨论"), post });
  await session(page, env.ORIGIN, member);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}&target=${target.entry}`);
  const old = page.getByText("旧版注释", { exact: true });
  await old.waitFor();
  await page.getByRole("button", { name: "写回复", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.fill("另一个想法");
  await erase(env, member, { kind: "entry", id: target.entry, confirm: true, fromTrash: false });
  await page.clock.fastForward(30000);
  await old.waitFor({ state: "hidden" });
  assert.match(await page.locator("body").innerText(), /可以继续讨论/);
  assert.equal(await editor.innerText(), "另一个想法");
});
