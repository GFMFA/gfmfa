import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { folder, organize } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { archive, createSpace } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { app, google, png, stored, upload } from "../provider.ts";
import { capture, open } from "./browser.ts";

// #104 Scheme A and #107. The breadcrumb remains above both arrangements.
test("both Drive arrangements preserve the current folder and its actions", async (t) => {
  const { env, page } = await open(t);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const link = (name: string) => page.getByRole("link", { name, exact: true });
  const add = async (name: string) => {
    await button("新建文件夹").click();
    await page.getByLabel("文件夹名称").fill(name);
    await button("创建").click();
    await link(name).waitFor();
  };
  await button("网盘").click();
  await add("展陈资料");
  await link("展陈资料").click();
  await add("主视觉打样");
  await add("展厅实拍");
  await capture(page, "folders-list");
  await button("网格").click();
  await page.reload();
  assert.equal(await button("网格").getAttribute("aria-pressed"), "true");
  await link("主视觉打样").waitFor();
  await capture(page, "folders-grid");
  await button("主视觉打样的操作").click();
  await button("重命名").click();
  await page.getByLabel("新名称").fill("终稿");
  await button("保存").click();
  await button("终稿的操作").click();
  await button("移动").click();
  await page.getByRole("dialog").getByRole("button", { name: "网盘首页" }).click();
  await button("移到这里").click();
  await link("终稿").waitFor({ state: "hidden" });
  await link("网盘首页").click();
  await link("终稿").waitFor();
  await page.goBack();
  await link("展厅实拍").waitFor();
  assert.equal(await link("终稿").count(), 0);
});

// #98. Both verbs must name the actual target and distinguish recoverability.
test("Folder removal names the subtree, defaults to cancel and offers Trash recovery", async (t) => {
  const { env, page, me: orgAdmin } = await open(t, true);
  await folder(env, orgAdmin, { space: "commons", name: "初选" });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("初选的操作").click();
  await button("立即永久删除").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/全部内容.*无法恢复/).waitFor();
  assert.ok(
    await dialog
      .getByRole("button", { name: "取消" })
      .evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press("Escape");
  await button("初选的操作").click();
  await button("移入回收站").click();
  await button("确认移入").click();
  await page.getByRole("link", { name: "初选" }).waitFor({ state: "hidden" });
  await button("管理").click();
  await page.getByRole("link", { name: "回收站" }).click();
  await button("恢复").click();
  await page.getByText("回收站为空。").waitFor();
  await button("网盘").click();
  await page.getByRole("link", { name: "初选" }).waitFor();
});

// #104, #107. The browser must actually send only the host's own cookie.
// https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
test("real browser exchanges a separate cookie for grid thumbnails, full images and downloads", async (t) => {
  const { page, env, me: orgAdmin } = await open(t);
  google(t);
  await stored(env, orgAdmin, "样片一.png", png);
  await stored(env, orgAdmin, "样片二.png", png);
  await page.goto(`${env.ORIGIN}/?tab=drive&layout=grid`);
  const thumb = page.getByRole("img", { name: "样片一.png", exact: true });
  await thumb.waitFor();
  await thumb.evaluate((img) => (img as HTMLImageElement).decode());
  const req = page.waitForRequest(
    (r) => r.url().startsWith(`${env.MEDIA_ORIGIN}/m/`) && !r.url().includes("thumb"),
  );
  await thumb.click();
  const media = await req;
  const cookie = (await media.headerValue("cookie")) ?? "";
  assert.match(cookie, /__Host-media=/);
  assert.doesNotMatch(cookie, /__Host-hq=/);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("img", { name: "样片一.png" }).waitFor();
  await page.keyboard.press("ArrowRight");
  await dialog.getByRole("img", { name: "样片二.png" }).waitFor();
  const save = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载原件" }).click();
  assert.equal((await save).suggestedFilename(), "样片二.png");
  await page.keyboard.press("Escape");
  assert.ok(
    await page
      .getByRole("button", { name: "预览样片一.png" })
      .evaluate((el) => el === document.activeElement),
  );
});

test("a document-only Drive grid opens without requesting media", async (t) => {
  const { page, env, me } = await open(t);
  google(t);
  await stored(env, me, "说明书.pdf", Buffer.from("%PDF-1.7\n%%EOF"));
  await stored(env, me, "清单.png", Buffer.from("plain text"));
  const media: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === env.MEDIA_ORIGIN || url.pathname === "/api/mediaCode")
      media.push(url.pathname);
  });
  await page.goto(`${env.ORIGIN}/?tab=drive&layout=grid`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("预览说明书.pdf").waitFor();
  await button("预览清单.png").waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await button("网格").getAttribute("aria-pressed"), "true");
  assert.deepEqual(media, []);
});

// ADR 0020. Worker checks cover the headers. Exercise the download a Member receives.
test("PDF files download intact with their original name", async (t) => {
  const { page, env, me: orgAdmin } = await open(t);
  const file = new TextEncoder().encode("%PDF-1.7\n%HQ test\n%%EOF");
  google(t);
  await stored(env, orgAdmin, "说明书.pdf", file);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览说明书.pdf" }).click();
  const dialog = page.getByRole("dialog", { name: "说明书.pdf" });
  await dialog.getByText("此格式暂不支持预览，请下载原件查看。").waitFor();
  const saved = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载原件" }).click();
  const download = await saved;
  assert.equal(download.suggestedFilename(), "说明书.pdf");
  assert.deepEqual(await readFile(await download.path()), Buffer.from(file));
});

// #104 copy modal. #107 names the exact warning and excludes archived destinations.
test("one copy picker names the destination and confirms wider disclosure", async (t) => {
  const { env, page, me: orgAdmin } = await open(t);
  google(t);
  const room = await createSpace(env, orgAdmin, { name: "入选作品", private: true });
  const closed = await createSpace(env, orgAdmin, { name: "去年作品" });
  await archive(env, orgAdmin, { ...closed, archive: true });
  await stored(env, orgAdmin, "展签.jpg", png, room.id);
  await page.goto(`${env.ORIGIN}/s/${room.id}?tab=drive`);
  await page.getByRole("button", { name: "展签.jpg的操作" }).click();
  const copy = page.getByRole("button", { name: "复制到网盘" });
  await copy.click();
  const modal = page.getByRole("dialog", { name: "复制到网盘" });
  const target = modal.getByLabel("目标空间");
  assert.equal(await target.inputValue(), room.id);
  assert.doesNotMatch(await modal.innerText(), /去年作品|目标空间全员可见/);
  await modal.getByLabel("副本名称").fill("候选.jpg");
  await target.selectOption({ label: "广场" });
  assert.equal(await modal.getByLabel("副本名称").inputValue(), "候选.jpg");
  await modal
    .getByText("目标空间全员可见。即使原件被永久删除，副本仍会保留。", { exact: true })
    .waitFor();
  await capture(page, "copy-warning");
  await modal.getByRole("button", { name: "确认复制" }).click();
  await modal.waitFor({ state: "hidden" });
  await page.getByRole("link", { name: "查看副本" }).click();
  await page.getByRole("button", { name: "预览候选.jpg" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/");
});

// #107 and #104. Keep a failed item visible after reload. Reselection verifies its contents.
test("the browser resumes only the missing batch item after reselecting its original", async (t) => {
  const { page, env } = await open(t);
  google(t, { interrupt: 0 });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const first = { name: "需要重试.txt", mimeType: "text/plain", buffer: Buffer.from("hello") };
  const other = { ...first, name: "已完成.txt" };
  await page.getByLabel("上传文件", { exact: true }).setInputFiles([first, other]);
  await page.getByRole("button", { name: "重试上传" }).waitFor({ timeout: 12000 });
  await page.getByRole("button", { name: "预览已完成.txt" }).waitFor();
  await capture(page, "partial-batch");
  await page.reload();
  await page
    .getByText(/上传未完成/)
    .first()
    .waitFor();
  const picker = page.getByLabel("重新选择需要重试.txt");
  await picker.setInputFiles({ ...first, buffer: Buffer.from("other") });
  await page.getByText(/文件不匹配/).waitFor();
  await picker.setInputFiles(first);
  await page.getByRole("button", { name: "继续上传" }).click();
  await page.getByRole("button", { name: "预览需要重试.txt" }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "预览需要重试.txt" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "预览已完成.txt" }).count(), 1);
  assert.equal(await page.getByText(/上传未完成/).count(), 0);
});

// #107. Resolve a previously copied link after both a move and a rename.
test("a File link from a Post follows a later rename and move to its exact row", async (t) => {
  const { env, page, me: owner } = await open(t);
  google(t);
  const space = "commons";
  const dir = await folder(env, owner, { space, name: "定稿" });
  const original = await stored(env, owner, "第一次校样.png", png);
  const head = await publish(env, owner, {
    ...opening(""),
    blocks: [
      {
        id: crypto.randomUUID(),
        schemaVersion: 1,
        type: "reference",
        data: { kind: "file", target: original.file },
      },
    ],
  });
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const href = await page.getByRole("link", { name: "第一次校样.png" }).getAttribute("href");
  assert.ok(href);
  await organize(env, owner, {
    id: original.file,
    version: 1,
    parent: dir.id,
    name: "印刷确认.png",
  });
  await stored(env, owner, "第一次校样.png", png);
  await page.goto(new URL(href, env.ORIGIN).href);
  const link = page.getByRole("button", { name: "预览印刷确认.png" });
  await link.waitFor();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("定稿").waitFor();
  assert.ok(await link.evaluate((el) => el === document.activeElement));
  assert.equal(await page.getByText("第一次校样.png").count(), 0);
  await capture(page, "moved-file");
});

// #104 and #107. The two navigation controls form one stable pair on a narrow phone.
test("mobile lightbox keeps previous and next side by side across a photo change", async (t) => {
  const { page, env, me: token } = await open(t, true);
  google(t);
  await stored(env, token, "北侧入口.png", png);
  await stored(env, token, "南侧展厅下午三点的自然光.png", png);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览北侧入口.png" }).tap();
  const dialog = page.getByRole("dialog");
  const back = dialog.getByRole("button", { name: "上一张" });
  const next = dialog.getByRole("button", { name: "下一张" });
  await dialog.getByRole("img", { name: "北侧入口.png" }).waitFor();
  const a = await back.boundingBox();
  const b = await next.boundingBox();
  assert.ok(a && b);
  assert.ok(Math.abs(a.y - b.y) < 1 && a.x < b.x);
  await next.tap();
  await dialog.getByRole("img", { name: "南侧展厅下午三点的自然光.png" }).waitFor();
  const c = await next.boundingBox();
  assert.ok(c && Math.abs(b.x - c.x) < 1 && Math.abs(b.y - c.y) < 1);
  assert.ok(c.height >= 44);
  await capture(page, "mobile-lightbox");
});

// #107. Two interrupted selections keep independent, unambiguous actions.
test("closing one upload batch names its files and leaves the next batch intact", async (t) => {
  const { env, page, me: owner } = await open(t, true);
  google(t);
  const client = app(env, owner);
  const a = upload("清单.txt", png);
  const b = { ...upload("展签.png", png), batch: a.batch };
  const c = upload("第二批.png", png);
  for (const input of [a, b, c]) assert.ok((await client.post("begin", input)).ok);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByLabel("重新选择清单.txt").waitFor();
  const group = page.getByRole("group").filter({ hasText: "清单.txt" });
  assert.equal(await group.getByRole("button", { name: "关闭批次" }).count(), 1);
  const close = group.getByRole("button", { name: "关闭批次" });
  await close.tap();
  const modal = page.getByRole("dialog");
  await modal.getByText(/展签.png/).waitFor();
  assert.doesNotMatch(await modal.innerText(), /第二批/);
  assert.equal(
    await modal
      .getByRole("button", { name: "取消" })
      .evaluate((node) => node === document.activeElement),
    true,
  );
  await page.keyboard.press("Escape");
  await close.tap();
  await modal.getByRole("button", { name: "确认关闭" }).tap();
  await modal.waitFor({ state: "detached" });
  await page.reload();
  await page.getByLabel("重新选择第二批.png").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /清单.txt|展签.png/);
});

// #107. Closing a tab can release a Playwright route, so interrupt at Drive before it accepts bytes.
for (let i = 0; i < 14; i++) test(`drive probe ${i}`, async (t) => {
  const { page, env } = await open(t);
  async function observe(where: string) {
    const rows = await env.DB.prepare("SELECT id, name, handle_id FROM upload_transfers").all();
    console.log(where, i, JSON.stringify(rows.results));
  }
  google(t, { interrupt: 0, beforeInterrupt: async () => {
    await observe("at-interrupt");
    await page.close();
  } });
  const drive = `${env.ORIGIN}/?tab=drive`;
  await page.goto(drive);
  page.on("response", (r) => {
    if (r.url().endsWith("/api/begin")) console.log("begin probe", i, r.status(), r.request().postData());
  });
  page.on("request", (r) => {
    if (r.url().includes("/upload/")) console.log("upload probe", i, r.url());
  });
  const closed = page.waitForEvent("close");
  const file = { name: "先发.txt", mimeType: "text/plain", buffer: Buffer.from("first") };
  const other = { ...file, name: "排队.txt", buffer: Buffer.from("second") };
  await page.getByLabel("上传文件", { exact: true }).setInputFiles([file, other]);
  await closed;
  const resumed = await page.context().newPage();
  resumed.setDefaultTimeout(7000);
  resumed.on("response", async (r) => {
    if (r.url().endsWith("/api/pending")) console.log("pending probe", i, await r.text());
  });
  await resumed.goto(drive);
  await resumed.getByLabel("重新选择先发.txt").waitFor();
  try {
    await resumed.getByLabel("重新选择排队.txt").setInputFiles(other);
  } catch (err) {
    await observe("at-failure");
    console.log("failed probe", i, await resumed.locator("body").innerText());
    throw err;
  }
  await resumed.getByRole("button", { name: "继续上传" }).click();
  await resumed.getByRole("button", { name: "预览排队.txt" }).waitFor();
  await resumed.getByLabel("重新选择先发.txt").waitFor();
});

// #107 Drive grid and the reported 375 px example. Folders must not crowd out photos.
test("a phone shows the first pair of photos below three folders without scrolling", async (t) => {
  const { env, page, me: member } = await open(t, true);
  google(t);
  for (const name of ["印刷样张", "场地记录", "导览手册"])
    await folder(env, member, { space: "commons", name });
  for (const name of ["中庭.png", "午后的展厅.png"]) await stored(env, member, name, png);
  await page.goto(`${env.ORIGIN}/?tab=drive&layout=grid`);
  const photos = page.getByRole("img", { name: /中庭|午后的展厅/ });
  const first = await photos.first().boundingBox();
  const second = await photos.nth(1).boundingBox();
  assert.ok(first && second);
  assert.ok(Math.abs(first.y - second.y) < 1 && first.x < second.x);
  assert.ok(first.y > 0 && first.y + first.height <= 812);
});

// #102 and #107: share and copy belong to the chosen File in either layout.
test("file actions stay together and return focus to the chosen File menu", async (t) => {
  const { env, page, me: member } = await open(t, true);
  google(t);
  await stored(env, member, "中庭.png", png);
  await page.goto(`${env.ORIGIN}/?tab=drive&layout=grid`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const options = button("中庭.png的操作");
  await options.waitFor();
  assert.equal(await button("分享到帖子").count(), 0);
  await options.tap();
  assert.ok(await button("分享到帖子").isVisible());
  await button("复制到网盘").tap();
  const dialog = page.getByRole("dialog", { name: "复制到网盘" });
  assert.equal(await dialog.getByLabel("副本名称").inputValue(), "中庭.png");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await options.evaluate((el) => document.activeElement === el));
});

// #104 popover placement. A short viewport may fit the menu but not on either side.
test("a folder menu keeps the last action visible in a short viewport", async (t) => {
  const { env, page, me: member } = await open(t, true);
  for (let i = 1; i <= 9; i++) await folder(env, member, { name: `样张 ${i}`, space: "commons" });
  await page.setViewportSize({ width: 375, height: 410 });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const options = page.getByRole("button", { name: "样张 4的操作" });
  await options.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await options.tap();
  const last = page.getByRole("button", { name: "立即永久删除", exact: true });
  await last.waitFor();
  await page.screenshot({ animations: "disabled" });
  const box = await last.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 410, JSON.stringify(box));
});

// #107 Drive hierarchy. The two creation actions must read as belonging to this destination.
test("a short upload destination shares its row with both creation actions on a phone", async (t) => {
  const { env, page } = await open(t, true);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const folder = await page.getByRole("button", { name: "新建文件夹" }).boundingBox();
  const upload = await page.getByRole("button", { name: "上传文件" }).boundingBox();
  const home = await page.getByRole("link", { name: "网盘首页", exact: true }).boundingBox();
  assert.ok(home && folder && upload);
  for (const button of [folder, upload]) {
    assert.ok(button.x > home.x && Math.abs(button.y - home.y) < 2 && button.height >= 44);
  }
});

// #107 File selection. The complete PNG sample is 68 bytes, independently of its name.
test("the Drive list gives the original size before preview", async (t) => {
  const { env, page, me: member } = await open(t);
  google(t);
  await stored(env, member, "日程.png", png);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览日程.png" }).waitFor();
  assert.ok(await page.getByText("68 字节", { exact: true }).isVisible());
});

// #107: Back after entering a Folder restores the parent listing at the same position.
test("Back from a nested Folder keeps the Member's place in Drive", async (t) => {
  const { env, page, me: member } = await open(t, true);
  for (let n = 10; n < 28; n++) await folder(env, member, { space: "commons", name: `批次 ${n}` });
  await page.setViewportSize({ width: 375, height: 560 });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const target = page.getByRole("link", { name: "批次 20", exact: true });
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const before = await target.boundingBox();
  await target.tap();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("批次 20").waitFor();
  await page.goBack();
  await page.getByRole("link", { name: "批次 27" }).waitFor();
  const after = await target.boundingBox();
  assert.ok(before && after && Math.abs(before.y - after.y) < 2, `${before?.y} to ${after?.y}`);
});

test("a failed Folder lookup waits for retry before showing destinations", async (t) => {
  const { env, page, me } = await open(t, true);
  google(t);
  await folder(env, me, { space: "commons", name: "原件" });
  await folder(env, me, { space: "commons", name: "目标" });
  await stored(env, me, "南岸.png", png);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "原件的操作" }).tap();
  await page.route(
    "**/api/drive",
    (route) => route.fulfill({ status: 400, json: { error: "请检查填写的内容后重试。" } }),
    { times: 1 },
  );
  await page.getByRole("button", { name: "移动", exact: true }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "重试" }).tap();
  await dialog.getByRole("button", { name: "目标" }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "原件" }).count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "南岸.png" }).count(), 0);
});

// #107 stories 36 and 39. Closing the picker keeps the chosen destination.
test("collapsing the folder picker keeps the path without offering hidden destinations", async (t) => {
  const { env, page, me } = await open(t, true);
  google(t);
  const space = "commons";
  const chosen = await folder(env, me, { space, name: "初选" });
  await folder(env, me, { space, parent: chosen.id, name: "二轮" });
  await stored(env, me, "南岸.png", png);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "南岸.png的操作" }).tap();
  await page.getByRole("button", { name: "复制到网盘" }).tap();
  const modal = page.getByRole("dialog", { name: "复制到网盘" });
  const pick = (name: string) => modal.getByRole("button", { name, exact: true });
  const listing = page.waitForResponse("**/api/drive");
  await pick("选择文件夹").tap();
  const { items }: { items: { id: string }[] } = await (await listing).json();
  assert.deepEqual(
    items.map((item) => item.id),
    [chosen.id],
  );
  await pick("初选").tap();
  await pick("二轮").waitFor();
  await pick("收起目录").tap();
  assert.match(await modal.innerText(), /初选/);
  assert.equal(await pick("二轮").count(), 0);
  await pick("确认复制").tap();
  await page.getByRole("link", { name: "查看副本" }).click();
  await page.getByRole("button", { name: "预览南岸.png" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("folder"), chosen.id);
});
