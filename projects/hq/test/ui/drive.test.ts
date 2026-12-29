import assert from "node:assert/strict";
import { test } from "node:test";
import { folder, organize } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { archive, createSpace } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { app, google, png, stored, upload } from "../provider.ts";
import { bootstrap } from "../site.ts";
import { capture, colorsAt, session, visit } from "./browser.ts";

// #104 Scheme A and #107. The breadcrumb remains above both arrangements.
test("both Drive arrangements preserve the current folder and its actions", async (t) => {
  const { env, page, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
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
  const { env, page, messages } = await visit(t, true);
  const orgAdmin = await bootstrap(env, messages);
  await folder(env, orgAdmin, { space: "commons", name: "初选" });
  await session(page, env.ORIGIN, orgAdmin);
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
  const { page, env, messages } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  google(t);
  await stored(env, orgAdmin, "样片一.png", png);
  await stored(env, orgAdmin, "样片二.png", png);
  await session(page, env.ORIGIN, orgAdmin);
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

// https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox
// #96. Generate an actual document with visible content, independent of HQ.
test("an isolated PDF preview retains an explicit original download", async (t) => {
  const { page, env, messages } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  await page.setContent(
    `<h1>布展 · 北门 10:30</h1><p>一楼集合</p><div style="width:120px;height:120px;background:#f0f"></div>`,
  );
  const file = await page.pdf({ format: "A5", printBackground: true });
  google(t);
  await stored(env, orgAdmin, "说明书.pdf", file);
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览说明书.pdf" }).click();
  const frame = page.locator("iframe[title='说明书.pdf']");
  await frame.waitFor();
  const permissions = await frame.getAttribute("sandbox");
  assert.notEqual(permissions, null);
  assert.doesNotMatch(permissions ?? "", /allow-same-origin|allow-top-navigation/);
  const download = page.getByRole("link", { name: "下载原件" });
  await download.waitFor();
  assert.ok(await frame.evaluate((el) => (el as HTMLIFrameElement).contentWindow !== null));
  await page.waitForLoadState("networkidle");
  const pixels = await frame.screenshot();
  // Verify the visible magenta square in the fixture, independently of the rendering library.
  const magenta = await page.evaluate(
    async (bytes) => {
      const img = await createImageBitmap(
        new Blob([Uint8Array.from(bytes)], { type: "image/png" }),
      );
      const canvas = new OffscreenCanvas(img.width, img.height);
      const paint = canvas.getContext("2d");
      if (!paint) return 0;
      paint.drawImage(img, 0, 0);
      const colors = paint.getImageData(0, 0, img.width, img.height).data;
      let count = 0;
      for (let i = 0; i < colors.length; i += 4)
        if (colors[i] > 210 && colors[i + 1] < 40 && colors[i + 2] > 210) count++;
      return count;
    },
    [...pixels],
  );
  await capture(page, "pdf-isolation");
  assert.ok(magenta > 100, "the preview must show the printed square");
});

// #104 copy modal. #107 names the exact warning and excludes archived destinations.
test("one copy picker names the destination and confirms wider disclosure", async (t) => {
  const { env, page, messages } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  google(t);
  const room = await createSpace(env, orgAdmin, { name: "入选作品", private: true });
  const closed = await createSpace(env, orgAdmin, { name: "去年作品" });
  await archive(env, orgAdmin, { ...closed, archive: true });
  await stored(env, orgAdmin, "展签.jpg", png, room.id);
  await session(page, env.ORIGIN, orgAdmin);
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
  const { page, env, messages } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  google(t, { interrupt: 0 });
  await session(page, env.ORIGIN, orgAdmin);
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
  const { env, page, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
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
  await session(page, env.ORIGIN, owner);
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
  const { page, env, messages } = await visit(t, true);
  const token = await bootstrap(env, messages);
  google(t);
  await stored(env, token, "北侧入口.png", png);
  await stored(env, token, "南侧展厅下午三点的自然光.png", png);
  await session(page, env.ORIGIN, token);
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
  const { env, page, messages } = await visit(t, true);
  const owner = await bootstrap(env, messages);
  google(t);
  const client = app(env, owner);
  const a = upload("清单.txt", png);
  const b = { ...upload("展签.png", png), batch: a.batch };
  const c = upload("第二批.png", png);
  for (const input of [a, b, c]) assert.ok((await client.post("begin", input)).ok);
  await session(page, env.ORIGIN, owner);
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

// #107: closing a tab during the first transfer must not lose a waiting File.
// https://playwright.dev/docs/api/class-route
test("leaving during the first transfer retains the whole waiting batch", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  google(t);
  await session(page, env.ORIGIN, owner);
  const drive = `${env.ORIGIN}/?tab=drive`;
  await page.goto(drive);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/upload/*",
    async (route) => {
      held.resolve();
      await release.promise;
      await route.abort("aborted");
    },
    { times: 1 },
  );
  const file = { name: "先发.txt", mimeType: "text/plain", buffer: Buffer.from("first") };
  const other = { ...file, name: "排队.txt", buffer: Buffer.from("second") };
  await page.getByLabel("上传文件", { exact: true }).setInputFiles([file, other]);
  await held.promise;
  try {
    await page.goto("about:blank");
  } finally {
    release.resolve();
  }
  await page.goto(drive);
  await page.getByLabel("重新选择先发.txt").waitFor();
  assert.equal(await page.getByLabel("重新选择排队.txt").count(), 1);
  await page.getByLabel("重新选择排队.txt").setInputFiles(other);
  await page.getByRole("button", { name: "继续上传" }).click();
  await page.getByRole("button", { name: "预览排队.txt" }).waitFor();
  await page.getByLabel("重新选择先发.txt").waitFor();
});

// #107 Drive grid and the reported 375 px example. Folders must not crowd out photos.
test("a phone shows the first pair of photos below three folders without scrolling", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  google(t);
  for (const name of ["印刷样张", "场地记录", "导览手册"])
    await folder(env, member, { space: "commons", name });
  for (const name of ["中庭.png", "午后的展厅.png"]) await stored(env, member, name, png);
  await session(page, env.ORIGIN, member);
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
  const { env, page, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  google(t);
  await stored(env, member, "中庭.png", png);
  await session(page, env.ORIGIN, member);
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
  const { env, page, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  for (let i = 1; i <= 9; i++) await folder(env, member, { name: `样张 ${i}`, space: "commons" });
  await session(page, env.ORIGIN, member);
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
  const { env, page, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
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
  const { env, page, messages } = await visit(t);
  const member = await bootstrap(env, messages);
  google(t);
  await stored(env, member, "日程.png", png);
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览日程.png" }).waitFor();
  assert.ok(await page.getByText("68 字节", { exact: true }).isVisible());
});

// #107: Back after entering a Folder restores the parent listing at the same position.
test("Back from a nested Folder keeps the Member's place in Drive", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  for (let n = 10; n < 28; n++) await folder(env, member, { space: "commons", name: `批次 ${n}` });
  await session(page, env.ORIGIN, member);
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

// #107: the primary row and the adjacent action have distinct hit areas.
test("Drive highlights only the action under the pointer", async (t) => {
  const { env, page, messages } = await visit(t);
  const me = await bootstrap(env, messages);
  await folder(env, me, { space: "commons", name: "沿江" });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const enter = page.getByRole("main").getByRole("link", { name: "沿江", exact: true });
  await enter.waitFor();
  const bounds = await enter.boundingBox();
  assert.ok(bounds);
  const background = () => colorsAt(enter, bounds.width / 2);
  const rest = await background();
  await enter.hover();
  assert.notDeepEqual(await background(), rest);
  await page.getByRole("button", { name: "沿江的操作" }).hover();
  assert.deepEqual(await background(), rest);
});

// #107 stories 36 and 39. Closing the picker keeps the chosen destination.
test("collapsing the folder picker keeps the path without offering hidden destinations", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const space = "commons";
  const chosen = await folder(env, me, { space, name: "初选" });
  await folder(env, me, { space, parent: chosen.id, name: "二轮" });
  await stored(env, me, "南岸.png", png);
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "南岸.png的操作" }).tap();
  await page.getByRole("button", { name: "复制到网盘" }).tap();
  const modal = page.getByRole("dialog", { name: "复制到网盘" });
  const pick = (name: string) => modal.getByRole("button", { name, exact: true });
  await pick("选择文件夹").tap();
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
