import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { editProfile } from "../../src/directory.ts";
import { folder, organize } from "../../src/drive.ts";
import worker from "../../src/index.ts";
import { lock, publish } from "../../src/posts.ts";
import { createSpace, membership } from "../../src/spaces.ts";
import { trash, trashItem } from "../../src/trash.ts";
import { opening } from "../post-data.ts";
import { google, png, stored } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

// #107 stories 31 and 35. An author's only writing may be the caption and the source.
test("copying a frozen photo draft keeps the name, caption and full source", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const member = await colleague(setup, lead);
  const head = await publish(env, lead, opening("展板选图"));
  google(t);
  await session(page, env.ORIGIN, member);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}&view=gallery`);
  await page.getByRole("button", { name: "写回复" }).click();
  await page.getByLabel("添加图片", { exact: true }).setInputFiles({
    name: "山下.png",
    mimeType: "image/png",
    buffer: Buffer.from(png),
  });
  await page.getByLabel("图片说明").fill("第二张的光线更均衡。");
  await page.getByLabel("来源网址").fill("https://photo.example.org/2");
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await lock(env, lead, { id: head.post, locked: true });
  await page.clock.fastForward(30000);
  await page.getByRole("button", { name: "复制草稿" }).click();
  await page.getByRole("button", { name: "已复制" }).waitFor();
  await capture(page, "frozen-photo");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(text, /山下\.png/);
  assert.match(text, /第二张的光线更均衡。/);
  assert.ok(text.includes("https://photo.example.org/2"));
});

// #107 stories 28 and 57. Reopening the same stale draft must offer a way forward.
test("conflicting edits keep the local text until the author chooses the latest version", async (t) => {
  const { page, browser, env, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  const head = await publish(env, member, opening("初稿"));
  const other = await browser.newPage({ ignoreHTTPSErrors: true, locale: "zh-CN" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  for (const [device, text] of [
    [page, "本机修改，留待核对"],
    [other, "另一台已保存的修改"],
  ] as const) {
    await session(device, env.ORIGIN, member);
    await device.goto(`${env.ORIGIN}/?post=${head.post}`);
    await device.getByRole("button", { name: "主帖操作" }).click();
    await device.getByRole("button", { name: "编辑", exact: true }).click();
    await device.getByRole("textbox", { name: "正文", exact: true }).fill(text);
  }
  await other.getByRole("button", { name: "保存修改" }).click();
  await other.getByText("另一台已保存的修改", { exact: true }).waitFor();
  await button("保存修改").click();
  await button("改用最新版").waitFor();
  await page.getByText("另一台已保存的修改", { exact: true }).waitFor();
  assert.equal(await editor.innerText(), "本机修改，留待核对");
  await capture(page, "conflict-compare");
  await button("改用最新版").click();
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await page.reload();
  await button("主帖操作").click();
  await button("编辑").click();
  assert.equal(await editor.innerText(), "本机修改，留待核对");
  await button("改用最新版").click();
  await page.getByRole("dialog").getByRole("button", { name: "确认放弃" }).click();
  await editor.getByText("另一台已保存的修改", { exact: true }).waitFor();
  await editor.fill("双方修改已核对");
  await button("保存修改").click();
  await editor.waitFor({ state: "detached" });
  await page.getByText("双方修改已核对", { exact: true }).waitFor();
});

// #107 stories 6 and 25. The author must be able to identify both targets before sending.
test("reopening an unsent reply identifies who was mentioned and which reply was cited", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const member = await colleague(setup, lead);
  const head = await publish(env, lead, opening("展签检查"));
  await publish(env, lead, { ...opening("请检查字号"), post: head.post });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await button("写回复").click();
  await button("# 帖内引用").click();
  await button("引用 #2").click();
  await button("@ 提及成员").click();
  await page.getByRole("dialog").getByRole("button", { name: /李文/ }).click();
  await button("取消").click();
  await page.reload();
  await button("写回复").click();
  await editor.getByText("#2", { exact: true }).waitFor();
  await editor.getByText("@李文", { exact: true }).waitFor();
  await capture(page, "draft-targets");
});

// #102, ADR 0018–0019. Read a mixed Entry in its authored order, even after a sibling edit.
test("interleaved images, writing and a Drive link survive editing the second passage", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  await folder(env, member, { space: "commons", name: "展签资料" });
  google(t);
  await session(page, env.ORIGIN, member);
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const write = page.getByRole("textbox", { name: /^正文/ }).last();
  const photo = (name: string) =>
    page.getByLabel("添加附件", { exact: true }).setInputFiles({
      name,
      mimeType: "image/png",
      buffer: Buffer.from(png),
    });
  await button("发新帖").click();
  await photo("取景一.png");
  await write.fill("入口左侧。");
  await photo("取景二.png");
  await button("插入网盘链接").click();
  await button("插入展签资料").click();
  await write.fill("靠窗待确认。");
  await capture(page, "mixed-writing");
  await button("发布帖子").click();
  const article = page.getByRole("article");
  await article.getByText("靠窗待确认。", { exact: true }).waitFor();
  assert.match(
    await article.innerText(),
    /取景一\.png.*入口左侧。.*取景二\.png.*展签资料.*靠窗待确认。/s,
  );
  await button("主帖操作").click();
  await button("编辑").click();
  await write.fill("靠窗已确认。");
  await button("保存修改").click();
  await write.waitFor({ state: "detached" });
  await page.reload();
  await article.getByText("靠窗已确认。", { exact: true }).waitFor();
  assert.match(
    await article.innerText(),
    /取景一\.png.*入口左侧。.*取景二\.png.*展签资料.*靠窗已确认。/s,
  );
  await capture(page, "mixed-reading");
});

// #107 stories 35 and 38. Locking a restored reply must keep the entire draft usable.
test("a restored draft copies both passages and their links in reading order", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const head = await publish(env, orgAdmin, opening("现场调整"));
  await folder(env, member, { space: "commons", name: "放样图" });
  await session(page, env.ORIGIN, member);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const write = page.getByRole("textbox", { name: /^正文/ }).last();
  await button("写回复").click();
  await write.fill("施工请看");
  await button("插入网盘链接").click();
  await button("插入放样图").click();
  await write.fill("请对照");
  await button("网页链接").click();
  await page.getByLabel("网址", { exact: true }).fill("https://example.org/mockup");
  await page.getByLabel(/链接文字/).fill("参考方案");
  await button("插入链接").click();
  await button("取消").click();
  await button("写回复").click();
  await write.getByText("参考方案", { exact: true }).waitFor();
  await lock(env, orgAdmin, { id: head.post, locked: true });
  await page.clock.fastForward(30000);
  await button("复制草稿").click();
  await button("已复制").waitFor();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(text, /施工请看.*放样图.*请对照.*参考方案.*https:\/\/example\.org\/mockup/s);
  await capture(page, "frozen-mixed");
});

// #107, inline writing and local drafts. A quick citation should follow the author's caret.
test("resuming a mixed reply keeps typing and quick citations in the passage being edited", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const author = await bootstrap(env, messages);
  const head = await publish(env, author, opening("展厅图纸"));
  await folder(env, author, { space: "commons", name: "现场图" });
  await session(page, env.ORIGIN, author);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const fields = page.getByRole("textbox", { name: /^正文/ });
  await button("写回复").click();
  await fields.first().fill("门边");
  await button("插入网盘链接").click();
  await button("插入现场图").click();
  await fields.last().fill("走道留空。");
  await fields.first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("放");
  await button("取消").click();
  await button("写回复").click();
  await fields.first().waitFor();
  await page.keyboard.insertText("花瓶");
  await button("# 帖内引用").click();
  await button("引用 #1").click();
  assert.match(await fields.first().innerText(), /门边放花瓶\s*#1/);
  assert.equal(await fields.last().innerText(), "走道留空。");
  await capture(page, "resumed-caret");
});

// #107 stories 20, 25 and 26. A citation in the text never redirects a direct reply.
test("a direct reply keeps its author and sentence separate from quick citations", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const colleagueId = await colleague(setup, writer);
  const head = await publish(env, writer, opening("检查参观动线"));
  const add = (body: string, token = writer) =>
    publish(env, token, { ...opening(body), post: head.post });
  await add("等现场图");
  await add("展台入口留给轮椅。", colleagueId);
  for (let n = 4; n <= 12; n++) await add(`尺寸记录 ${n}`);
  await session(page, env.ORIGIN, writer);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page
    .getByRole("article")
    .filter({ hasText: "展台入口" })
    .getByRole("button", { name: "回复", exact: true })
    .tap();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  const form = page.locator("form").filter({ has: editor });
  await editor.waitFor();
  await capture(page, "direct-reply");
  const target = await form.getByText("展台入口留给轮椅。", { exact: true }).boundingBox();
  const send = await form.getByRole("button", { name: "发送回复" }).boundingBox();
  assert.ok(
    target && target.y >= 0 && send && send.y + send.height <= 812,
    JSON.stringify({ target, send }),
  );
  assert.match(await form.innerText(), /回复.*李澄.*#3.*展台入口留给轮椅。/s);
  assert.ok(await editor.evaluate((node) => document.activeElement === node));
  await page.setViewportSize({ width: 375, height: 410 });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const label = await form.getByText(/回复.*李澄.*#3/).boundingBox();
  const action = await form.getByRole("button", { name: "发送回复" }).boundingBox();
  assert.ok(
    label && label.y >= 0 && action && action.y + action.height <= 410,
    JSON.stringify({ label, action }),
  );
  await form.getByRole("button", { name: "# 帖内引用" }).tap();
  await form.getByRole("button", { name: "引用 #3", exact: true }).tap();
  assert.match(await editor.innerText(), /#3/);
  await page.keyboard.insertText("请对照 ");
  await form.getByRole("button", { name: "# 帖内引用" }).tap();
  await form
    .getByRole("group", { name: "帖内引用" })
    .getByRole("button", { name: "引用 #12" })
    .tap();
  await page.keyboard.insertText(" 的宽度。");
  assert.match(await editor.innerText(), /请对照\s*#12\s*的宽度。/);
  await form.getByRole("button", { name: "发送回复" }).tap();
  const reply = page.getByRole("article").filter({ hasText: "请对照" });
  await reply.getByText("回复 #3", { exact: true }).waitFor();
  await reply.getByRole("button", { name: "帖内引用 #3" }).waitFor();
  await reply.getByRole("button", { name: "帖内引用 #12" }).waitFor();
});

// ADR 0018 and 0019. Resorting a long Post can move the target to another page.
test("sorting a long Post keeps the addressed reply identifiable beyond the page", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const observer = await colleague(setup, writer);
  const head = await publish(env, writer, opening("巡场记录"));
  for (let n = 2; n <= 34; n++)
    await publish(env, n === 3 ? observer : writer, {
      ...opening(n === 3 ? "东门旁需要坡道。" : `现场照片 ${n}`),
      post: head.post,
    });
  await session(page, env.ORIGIN, writer);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page
    .getByRole("article")
    .filter({ hasText: "东门旁" })
    .getByRole("button", { name: "回复", exact: true })
    .click();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.fill("我去量一下坡度");
  await page.getByRole("button", { name: "视图内排列" }).click();
  await page.getByRole("button", { name: "最新在前" }).click();
  await page.getByRole("article").filter({ hasText: "现场照片 34" }).waitFor();
  const form = page.locator("form").filter({ has: editor });
  await form.getByText("东门旁需要坡道。", { exact: true }).waitFor();
  assert.match(await form.innerText(), /回复.*李澄.*#3/s);
  assert.equal(await editor.innerText(), "我去量一下坡度");
  await form.scrollIntoViewIfNeeded();
  await capture(page, "reply-after-sort");
});

// ADR 0018. A reply target can disappear while the writer is looking at another view.
test("withdrawing an off-page target removes its name and text from the reply form", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const author = await colleague(setup, writer);
  const head = await publish(env, writer, opening("动线调整"));
  const target = await publish(env, author, { ...opening("东门改成出口"), post: head.post });
  await session(page, env.ORIGIN, writer);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page
    .getByRole("article")
    .filter({ hasText: "东门改成出口" })
    .getByRole("button", { name: "回复", exact: true })
    .click();
  const draft = page.getByRole("textbox", { name: "正文", exact: true });
  await draft.fill("我去核对");
  await page.getByRole("button", { name: "画廊", exact: true }).click();
  await page.getByRole("button", { name: "查看讨论" }).waitFor();
  const form = page.locator("form").filter({ has: draft });
  await form.getByText("东门改成出口", { exact: true }).waitFor();
  await trash(env, author, { kind: "entry", id: target.entry });
  await page.clock.fastForward(30000);
  await form.getByText("回复 此内容不可用", { exact: true }).waitFor();
  assert.doesNotMatch(await form.innerText(), /李澄|东门改成出口/);
  assert.equal(await draft.innerText(), "我去核对");
});

// #107. The audience still matters when the writing surface covers the Space header.
test("new Posts and edits identify the private destination beside the action", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const writer = await bootstrap(env, messages);
  const room = await createSpace(env, writer, { name: "总图会审", private: true });
  await session(page, env.ORIGIN, writer);
  await page.goto(`${env.ORIGIN}/s/${room.id}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  const form = page.locator("form").filter({ has: editor });
  await button("发新帖").tap();
  await editor.fill("请核对最后一版");
  await capture(page, "private-post");
  assert.match(await form.innerText(), /总图会审.*仅空间成员可见/s);
  await button("发布帖子").tap();
  await button("主帖操作").tap();
  await button("编辑").tap();
  await editor.waitFor();
  assert.match(await form.innerText(), /总图会审.*仅空间成员可见/s);
  assert.equal(await editor.innerText(), "请核对最后一版");
});

// #107 and ADR 0013. A Reference retains the visibility of its own Space.
test("same-named Drive links identify their own Space and audience before removal", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const writer = await bootstrap(env, messages);
  const open = await createSpace(env, writer, { name: "图纸发布" });
  const privateSpace = await createSpace(env, writer, { name: "内部校对", private: true });
  google(t);
  for (const space of [open, privateSpace]) await stored(env, writer, "展签.png", png, space.id);
  await session(page, env.ORIGIN, writer);
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("发新帖").tap();
  const dialog = page.getByRole("dialog", { name: "发新帖" });
  for (const space of [open, privateSpace]) {
    await button("插入网盘链接").tap();
    await page.getByLabel("所在空间").selectOption({ value: space.id });
    await button("插入展签.png").tap();
  }
  await dialog.getByText("展签.png", { exact: true }).nth(1).waitFor();
  await capture(page, "reference-audiences");
  assert.match(
    await dialog.innerText(),
    /展签\.png.*图纸发布.*全员可见.*展签\.png.*内部校对.*仅该空间成员可见/s,
  );
  await dialog.getByRole("button", { name: /移除链接.*展签\.png.*内部校对/ }).tap();
  await dialog.getByText("展签.png", { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /图纸发布/);
  assert.doesNotMatch(await dialog.innerText(), /内部校对/);
});

// #107 and ADR 0013. Access can change between the last foreground refresh and a copy.
test("copying a reply resolves current Drive names and omits revoked details and writing cues", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const writer = await colleague(setup, lead);
  const privateSpace = await createSpace(env, writer, { name: "内部校对", private: true });
  const privateRoom = await createSpace(env, lead, { name: "布展预算", private: true });
  const change = { ...privateRoom, member: (await home(env, writer)).me.id };
  await membership(env, lead, { ...change, add: true });
  google(t);
  const sketch = await stored(env, lead, "草图.png", png);
  const proof = await stored(env, writer, "校样.png", png, privateSpace.id);
  await stored(env, lead, "秘密报价.png", png, privateRoom.id);
  const head = await publish(env, lead, opening("新展厅"));
  await publish(env, lead, { ...opening("这次换成哪一版？"), post: head.post });
  await session(page, env.ORIGIN, writer);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("回复").click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("请核对这几张");
  for (const [id, name] of [
    ["commons", "草图.png"],
    [privateSpace.id, "校样.png"],
    [privateRoom.id, "秘密报价.png"],
  ]) {
    await button("插入网盘链接").click();
    await page.getByLabel("所在空间").selectOption({ value: id });
    await button(`插入${name}`).click();
  }
  await page.getByText("秘密报价.png", { exact: true }).waitFor();
  await lock(env, lead, { id: head.post, locked: true });
  await page.clock.fastForward(30000);
  await button("复制草稿").waitFor();
  await organize(env, lead, { id: sketch.file, version: 1, name: "平面.png" });
  await membership(env, lead, { ...change, add: false });
  await button("复制草稿").click();
  await button("已复制").waitFor();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.deepEqual(text.split(/\r?\n/), [
    "请核对这几张",
    `平面.png ${env.ORIGIN}/?tab=drive&item=${sketch.file}`,
    `校样.png ${env.ORIGIN}/s/${privateSpace.id}?tab=drive&item=${proof.file}`,
    "此内容不可用",
  ]);
  const form = page.locator("form").filter({ has: button("已复制") });
  assert.doesNotMatch(await form.innerText(), /秘密报价|布展预算|草图/);
  await capture(page, "copy-current-links");
});

// ADR 0019. Sharing again requests the selected File even if its first link was removed.
test("sharing again restores the chosen File once alongside the saved writing", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const writer = await bootstrap(env, messages);
  const privateSpace = await createSpace(env, writer, { name: "展览预审", private: true });
  google(t);
  await stored(env, writer, "展厅.png", png, privateSpace.id);
  await session(page, env.ORIGIN, writer);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${env.ORIGIN}/s/${privateSpace.id}?tab=drive`);
  const dialog = page.getByRole("dialog", { name: "发新帖" });
  const editor = dialog.getByRole("textbox", { name: "正文", exact: true });
  const link = dialog.getByText("展厅.png", { exact: true });
  async function share() {
    await page.getByRole("button", { name: "展厅.png的操作" }).tap();
    await page.getByRole("button", { name: "分享到帖子" }).tap();
    await editor.waitFor();
  }
  await share();
  await editor.fill("请复核北墙尺寸");
  await dialog.getByRole("button", { name: "移除链接展厅.png" }).tap();
  await dialog.getByRole("button", { name: "取消" }).tap();
  await share();
  assert.equal(await editor.innerText(), "请复核北墙尺寸");
  await dialog.getByText("正在读取", { exact: true }).waitFor({ state: "hidden" });
  await capture(page, "share-again");
  assert.equal(await link.count(), 1);
  assert.match(await dialog.innerText(), /展览预审.*仅空间成员可见/s);
  await editor.fill("请复核北墙尺寸。");
  await dialog.getByRole("button", { name: "取消" }).tap();
  await share();
  await link.waitFor();
  await dialog.getByRole("button", { name: "发布帖子" }).tap();
  const article = page.getByRole("article");
  await article.getByText("请复核北墙尺寸。", { exact: true }).waitFor();
  await article.getByRole("link", { name: "展厅.png" }).waitFor();
  assert.doesNotMatch(await article.innerText(), /展览预审|仅空间成员可见/);
});

// ADR 0013. An older response may finish after a copy has discovered removal.
test("a delayed refresh cannot bring back a removed Drive name after copying", async (t) => {
  const { page, env, messages } = await visit(t);
  const writer = await bootstrap(env, messages);
  const head = await publish(env, writer, opening("总图"));
  const item = await folder(env, writer, { space: "commons", name: "已作废的旧版" });
  await session(page, env.ORIGIN, writer);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").click();
  await button("插入网盘链接").click();
  await button("插入已作废的旧版").click();
  await page.getByText("已作废的旧版", { exact: true }).waitFor();
  const held = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route(
    "**/api/links",
    async (route) => {
      const req = route.request();
      const response = await worker.fetch(
        new Request(req.url(), {
          method: req.method(),
          headers: await req.allHeaders(),
          body: req.postData(),
        }),
        env,
      );
      held.resolve();
      await deliver.promise;
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    },
    { times: 1 },
  );
  try {
    await lock(env, writer, { id: head.post, locked: true });
    await page.clock.fastForward(30000);
    await button("复制草稿").waitFor();
    await held.promise;
    await trashItem(env, writer, item);
    await button("复制草稿").click();
    await button("已复制").waitFor();
    await page.getByText("此内容不可用", { exact: true }).waitFor();
    const late = page.waitForResponse("**/api/links");
    deliver.resolve();
    await (await late).finished();
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await capture(page, "late-drive-refresh");
    assert.doesNotMatch(await page.locator("form").innerText(), /已作废的旧版/);
  } finally {
    deliver.resolve();
  }
});

// #98, #107 and ADR 0014. Private mentions remain selectable outside the Space.
test("private mention search distinguishes two namesakes by who can receive a signal", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const room = await createSpace(env, writer, { name: "布展预审", private: true });
  const photographer = await colleague(setup, writer, "photo@example.org", "林晨");
  const installer = await colleague(setup, writer, "site@example.org", "林晨");
  for (const [member, bio] of [
    [photographer, "展览摄影"],
    [installer, "现场布展"],
  ]) {
    const { me } = await home(env, member);
    await editProfile(env, member, {
      profileVersion: me.profileVersion,
      displayName: "",
      bio,
      contacts: "",
    });
  }
  await membership(env, writer, { ...room, member: (await home(env, installer)).me.id, add: true });
  await session(page, env.ORIGIN, writer);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${env.ORIGIN}/s/${room.id}`);
  await page.getByRole("button", { name: "发新帖" }).tap();
  await page.getByRole("button", { name: "@ 提及成员" }).tap();
  const picker = page.getByRole("dialog", { name: "提及成员" });
  await picker.getByRole("searchbox").fill("林晨");
  await picker.getByRole("button", { name: /现场布展/ }).waitFor();
  await capture(page, "private-namesakes");
  assert.match(await picker.innerText(), /本空间成员.*现场布展.*未加入空间，收不到提醒.*展览摄影/s);
  const outside = picker.getByRole("group", { name: "未加入空间，收不到提醒" });
  await outside.getByRole("button", { name: /林晨.*展览摄影/ }).tap();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.getByText("@林晨", { exact: true }).waitFor();
  await page.getByRole("button", { name: "发布帖子" }).tap();
  const article = page.getByRole("article");
  await article.getByText("@林晨", { exact: true }).waitFor();
  assert.doesNotMatch(await article.innerText(), /本空间成员|未加入空间|收不到提醒/);
});

// ADR 0014. A failed refresh cannot keep advertising outdated eligibility.
test("private mention search withdraws stale membership on failure and can retry", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const member = await colleague(setup, writer);
  const room = await createSpace(env, writer, { name: "布展预审", private: true });
  const change = { ...room, member: (await home(env, member)).me.id };
  await membership(env, writer, { ...change, add: true });
  await session(page, env.ORIGIN, writer);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/s/${room.id}`);
  await page.getByRole("button", { name: "发新帖" }).click();
  await page.getByRole("button", { name: "@ 提及成员" }).click();
  const picker = page.getByRole("dialog", { name: "提及成员" });
  await picker.getByRole("searchbox").fill("lc");
  await picker
    .getByRole("group", { name: "本空间成员" })
    .getByRole("button", { name: /李澄/ })
    .waitFor();
  await membership(env, writer, { ...change, add: false });
  await page.route("**/api/overview", (route) => route.abort(), { times: 1 });
  await page.clock.fastForward(30000);
  await picker.getByRole("alert").waitFor();
  assert.equal(await picker.getByRole("group").count(), 0);
  await capture(page, "mention-retry");
  await picker.getByRole("button", { name: "重试" }).click();
  const outside = picker.getByRole("group", { name: "未加入空间，收不到提醒" });
  await outside.getByRole("button", { name: /李澄/ }).waitFor();
  assert.equal(await picker.getByRole("searchbox").inputValue(), "lc");
  assert.equal(await picker.getByRole("group", { name: "本空间成员" }).count(), 0);
});
