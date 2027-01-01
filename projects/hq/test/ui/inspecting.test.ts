import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Request } from "playwright";
import { folder, organize } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { eraseItem, restore, trashItem } from "../../src/trash.ts";
import { opening, prose, referenceBlock } from "../post-data.ts";
import { google, png, stored } from "../provider.ts";
import { bootstrap } from "../site.ts";
import { capture, localReply, open, session, visit } from "./browser.ts";

// #104 and #107. Inspecting a File should leave the original keyboard target intact.
test("clicking outside a photo returns to the original File", async (t) => {
  const { env, page, messages } = await visit(t);
  const reader = await bootstrap(env, messages);
  google(t);
  await stored(env, reader, "试拍.png", png);
  await session(page, env.ORIGIN, reader);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const file = page.getByRole("button", { name: "预览试拍.png" });
  await file.click();
  const photo = page.getByRole("dialog").getByRole("img", { name: "试拍.png" });
  await photo.click();
  assert.ok(await photo.isVisible());
  await page.mouse.click(6, 6);
  await photo.waitFor({ state: "hidden" });
  assert.ok(await file.evaluate((element) => document.activeElement === element));
});

test("the live Drive sequence follows the selected File through a rename and closes on removal", async (t) => {
  const { env, page, me: owner } = await open(t);
  google(t);
  await stored(env, owner, "01.png", png);
  const second = await stored(env, owner, "02.png", png);
  await stored(env, owner, "03.png", png);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览01.png" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("img", { name: "01.png" }).waitFor();
  await page.keyboard.press("ArrowRight");
  await dialog.getByRole("img", { name: "02.png" }).waitFor();

  const renamed = await organize(env, owner, { id: second.file, version: 1, name: "04.png" });
  await page.clock.fastForward(30000);
  await dialog.getByRole("img", { name: "04.png" }).waitFor();
  await dialog.getByText("3 / 3").waitFor();
  assert.ok(await dialog.getByRole("button", { name: "下一张" }).isDisabled());

  const receipt = await trashItem(env, owner, { id: second.file, version: renamed.version });
  await page.clock.fastForward(30000);
  await dialog.waitFor({ state: "detached" });
  await restore(env, owner, { ...receipt, id: second.file });
  await page.clock.fastForward(30000);
  await page.getByRole("button", { name: "预览04.png" }).waitFor();
  assert.equal(await dialog.count(), 0);
});

async function filePost(t: TestContext, name: string, intro = "") {
  const { env, page, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  google(t);
  const photo = await stored(env, owner, name, png);
  const head = await publish(env, owner, {
    ...opening(""),
    blocks: [...(intro ? [prose(intro)] : []), referenceBlock(photo.file)],
  });
  await session(page, env.ORIGIN, owner);
  return {
    env,
    page,
    owner,
    file: photo.file,
    post: head.post,
    url: `${env.ORIGIN}/?post=${head.post}`,
  };
}

async function fileReply(t: TestContext, name: string) {
  const input = await filePost(t, name);
  await publish(input.env, input.owner, {
    ...opening(""),
    post: input.post,
    blocks: [referenceBlock(input.file)],
  });
  return input;
}

// #107, story 37. Reading the referenced File and leaving the Post are different actions.
test("a File Reference opens in place and retains a separate Drive link", async (t) => {
  const { page, url } = await filePost(t, "路口.png");
  await page.goto(url);
  const drive = page.getByRole("link", { name: /网盘.*路口.png/ });
  const inspect = page.getByRole("button", { name: "预览路口.png" });
  await page.getByRole("article").first().waitFor();
  const post = page.url();
  await inspect.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("img", { name: "路口.png" }).waitFor();
  assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)));
  assert.equal(page.url(), post);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await inspect.evaluate((element) => document.activeElement === element));
  await drive.press("Enter");
  await page.getByRole("navigation", { name: "当前位置" }).waitFor();
  await page.getByRole("button", { name: "预览路口.png" }).waitFor();
  await page.goBack();
  await drive.waitFor();
  assert.ok(await drive.evaluate((el) => el === document.activeElement));
});

// The Entry under an open preview must keep its place even when the wheel reaches the backdrop.
test("scrolling over a preview preserves the reading position", async (t) => {
  const { page, url } = await filePost(t, "标记.png", "过了桥就能看见对岸的码头。".repeat(200));
  await page.goto(url);
  const mark = page.getByRole("button", { name: "预览标记.png" });
  await mark.scrollIntoViewIfNeeded();
  const top = await mark.evaluate((element) => element.getBoundingClientRect().top);
  assert.ok(await page.evaluate(() => window.scrollY > 300));
  await mark.click();
  await page.getByRole("dialog").getByRole("img").waitFor();
  await page.mouse.move(6, 6);
  await page.mouse.wheel(0, -260);
  // Playwright dispatches the wheel before the browser paints its effect.
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.equal(await mark.evaluate((element) => element.getBoundingClientRect().top), top);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await mark.evaluate((element) => element.getBoundingClientRect().top), top);
});

// #107. A Folder Reference previews the current contents, without starting a second Drive.
test("tapping a Folder Reference shows its live contents before opening Drive", async (t) => {
  const { env, page, me: owner } = await open(t, true);
  const space = "commons";
  const dir = await folder(env, owner, { space, name: "工作台" });
  const head = await publish(env, owner, {
    ...opening(""),
    blocks: [referenceBlock(dir.id, "folder")],
  });
  await folder(env, owner, { space, parent: dir.id, name: "素材" });
  await folder(env, owner, { space, name: "外部资料" });
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("article").first().waitFor();
  // A colleague adds this after the reader opens the Post.
  await folder(env, owner, { space, parent: dir.id, name: "定稿" });
  const post = page.url();
  await page.getByRole("button", { name: "预览工作台" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("定稿", { exact: true }).waitFor();
  await dialog.getByText("素材", { exact: true }).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /外部资料/);
  assert.equal(page.url(), post);
  await capture(page, "folder-inspection");
  await dialog.getByRole("link", { name: "在网盘中打开" }).tap();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("工作台").waitFor();
});

// #107. Opening a Reference is a new read, even before the next foreground check.
test("a withdrawn File Reference cannot open a stale preview", async (t) => {
  const { page, url, owner, env, file } = await filePost(t, "内部校样.png");
  await page.goto(url);
  const inspect = page.getByRole("button", { name: "预览内部校样.png" });
  await inspect.waitFor();
  await eraseItem(env, owner, { id: file, version: 1, confirm: true, fromTrash: false });
  await inspect.click();
  await page.getByText("此内容不可用", { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /内部校样|下载原件/);
  assert.equal(await page.getByRole("dialog").count(), 0);
});

// A previously revoked target becomes readable again, but the old preview must remain closed.
for (const view of ["discussion", "gallery"]) {
  test(`restoring a reference in ${view} does not reopen the preview`, async (t) => {
    const { page, env, owner, file, url } = await (view === "gallery" ? fileReply : filePost)(
      t,
      "邀请函.png",
    );
    await page.clock.install();
    await page.goto(`${url}&view=${view}`);
    const reader = view === "gallery" ? page.getByRole("figure") : page;
    const inspect = reader.getByRole("button", { name: "预览邀请函.png" });
    await inspect.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("img", { name: "邀请函.png" }).waitFor();
    // Let the Post receive its authorization update before an in-flight preview refresh.
    // https://playwright.dev/docs/api/class-route
    const release = Promise.withResolvers<void>();
    t.after(() => release.resolve());
    await page.route(
      "**/api/links",
      async (route) => {
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const receipt = await trashItem(env, owner, { id: file, version: 1 });
    await page.clock.fastForward(30000);
    await page.getByText("此内容不可用", { exact: true }).waitFor();
    assert.equal(await dialog.count(), 0);
    release.resolve();
    await restore(env, owner, { ...receipt, id: file });
    await page.clock.fastForward(30000);
    await inspect.waitFor();
    assert.equal(await dialog.count(), 0);
  });
}

// Table keeps one preview and one source action per referenced image.
test("Table gives a referenced photo one preview and a separate Drive link", async (t) => {
  const { page, url } = await fileReply(t, "路演.png");
  await page.goto(`${url}&view=table`);
  const table = page.getByRole("table", { name: "本帖回复" });
  await table.getByRole("link", { name: /网盘.*路演.png/ }).waitFor();
  const inspect = table.getByRole("button", { name: "预览路演.png" });
  assert.equal(await inspect.count(), 1);
  await inspect.click();
  await page.getByRole("dialog").getByRole("img", { name: "路演.png" }).waitFor();
});

// Gallery, Discussion and Table all expose where to find a referenced File.
test("Gallery keeps the reply and Drive destinations with a referenced photo", async (t) => {
  const { page, url } = await fileReply(t, "渡口.png");
  await page.goto(`${url}&view=gallery`);
  const figure = page
    .getByRole("figure")
    .filter({ has: page.getByRole("button", { name: "预览渡口.png" }) });
  await figure.getByRole("button", { name: "回到 #2" }).waitFor();
  const source = figure.getByRole("link", { name: /网盘.*渡口.png/ });
  await source.waitFor();
  await figure.getByRole("button", { name: "预览渡口.png" }).click();
  const preview = page.getByRole("dialog");
  const link = preview.getByRole("link", { name: /网盘.*渡口.png/ });
  await link.click();
  await page.getByRole("navigation", { name: "当前位置" }).waitFor();
  const target = page.getByRole("button", { name: "预览渡口.png" });
  await target.waitFor();
  assert.ok(await target.evaluate((el) => el === document.activeElement));
});

// A delayed media response may not take over the next photo. Only delay the actual request.
// https://playwright.dev/docs/api/class-route
test("a slow photo shows a waiting state without blocking the next photo", async (t) => {
  const { env, page, me: owner } = await open(t);
  google(t);
  const first = await stored(env, owner, "01.png", png);
  await stored(env, owner, "02.png", png);
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const held = Promise.withResolvers<Request>();
  await page.route(`**/m/${first.handle}`, async (route) => {
    held.resolve(route.request());
    await release.promise;
    await route.continue();
  });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览01.png" }).click();
  const dialog = page.getByRole("dialog");
  const waiting = dialog.getByRole("status", { name: "正在加载图片" });
  await waiting.waitFor();
  const request = await held.promise;
  await capture(page, "loading-inspection");
  await dialog.getByRole("button", { name: "下一张" }).click();
  const current = dialog.getByRole("img", { name: "02.png" });
  await current.waitFor();
  release.resolve();
  await (await request.response())?.finished();
  await current.evaluate((el) => (el as HTMLImageElement).decode());
  assert.equal(await waiting.count(), 0);
  assert.ok(await current.isVisible());
});

test("the narrowest phone keeps the photo actions together under its filename", async (t) => {
  const { page, env, me: owner } = await open(t, true);
  google(t);
  const first = await stored(env, owner, "甲.png", png);
  const second = await stored(env, owner, "乙.png", png);
  const { post } = await publish(env, owner, opening("草图比选"));
  await publish(env, owner, {
    ...opening(""),
    post,
    blocks: [referenceBlock(first.file), referenceBlock(second.file)],
  });
  await page.setViewportSize({ width: 320, height: 580 });
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  await page.getByRole("button", { name: "预览甲.png" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("img", { name: "甲.png" }).waitFor();
  const next = await dialog.getByRole("button", { name: "下一张" }).boundingBox();
  const jump = await dialog.getByRole("button", { name: "回到 #2 讨论" }).boundingBox();
  const close = await dialog.getByRole("button", { name: "关闭" }).boundingBox();
  assert.ok(next && jump && close);
  assert.ok(close.y < next.y && Math.abs(next.y - jump.y) < 1);
});

test("Gallery rechecks a withdrawn Drive photo before showing its details", async (t) => {
  const { page, url, env, owner, file } = await fileReply(t, "校对稿.png");
  await page.goto(`${url}&view=gallery`);
  const inspect = page.getByRole("figure").getByRole("button", { name: "预览校对稿.png" });
  await inspect.waitFor();
  await eraseItem(env, owner, { id: file, version: 1, confirm: true, fromTrash: false });
  await inspect.click();
  await page.getByText("此内容不可用", { exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.getByRole("link", { name: /校对稿/ }).count(), 0);
});

// #107. Unsupported types remain downloads. Identify the object before the Member commits.
test("a download-only file shows its name and size before download", async (t) => {
  const { env, page, me: owner } = await open(t);
  google(t);
  await stored(env, owner, "清单.txt", new TextEncoder().encode("abc"));
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览清单.txt" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("link", { name: "下载原件" }).waitFor();
  await dialog.getByRole("heading", { name: "清单.txt" }).waitFor();
  assert.match(await dialog.innerText(), /3 字节/);
});

test("withdrawal from an already open Drive listing leaves no stale download preview", async (t) => {
  const { env, page, me: owner } = await open(t);
  google(t);
  const first = await stored(env, owner, "清单.txt", new TextEncoder().encode("abc"));
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const preview = page.getByRole("button", { name: "预览清单.txt" });
  await preview.waitFor();
  await eraseItem(env, owner, { id: first.file, version: 1, confirm: true, fromTrash: false });
  await preview.click();
  await preview.waitFor({ state: "detached", timeout: 3000 });
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.getByRole("link", { name: "下载原件" }).count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /清单\.txt/);
});

test("readers can step past a photo while its current Drive access is still loading", async (t) => {
  const { env, page, me: owner } = await open(t);
  google(t);
  await stored(env, owner, "01.png", png);
  const second = await stored(env, owner, "02.png", png);
  await stored(env, owner, "03.png", png);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "预览01.png" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("img", { name: "01.png" }).waitFor();
  const checkingSecond = (request: Request) => {
    if (!request.url().endsWith("/api/links")) return false;
    const { ids } = request.postDataJSON();
    return ids.length === 1 && ids[0] === second.file;
  };
  async function expectPending() {
    await dialog.getByText("2 / 3").waitFor();
    assert.doesNotMatch(await dialog.innerText(), /02\.png/);
    assert.equal(await dialog.getByRole("link", { name: "下载原件" }).count(), 0);
  }
  const held: Request[] = [];
  const release = Promise.withResolvers<void>();
  await page.route("**/api/links", async (route) => {
    if (!checkingSecond(route.request())) return route.continue();
    held.push(route.request());
    const reply = await localReply(env, route.request());
    await release.promise;
    await route.fulfill(reply);
  });
  try {
    await Promise.all([page.waitForRequest(checkingSecond), page.keyboard.press("ArrowRight")]);
    await expectPending();
    // A foreground refresh rechecks the selected File while its first request is pending.
    await Promise.all([page.waitForRequest(checkingSecond), page.clock.fastForward(20000)]);
    await expectPending();
    await page.keyboard.press("ArrowRight");
    await dialog.getByRole("img", { name: "03.png" }).waitFor({ timeout: 3000 });
    assert.ok(held.length >= 2);
  } finally {
    release.resolve();
  }
  for (const request of held) {
    const response = await request.response();
    assert.ok(response);
    assert.equal(response.status(), 200);
    assert.equal(await response.finished(), null);
  }
  await dialog.getByRole("img", { name: "03.png" }).evaluate((el: HTMLImageElement) => el.decode());
  assert.doesNotMatch(await dialog.innerText(), /02\.png/);
  const saved = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载原件" }).click();
  assert.equal((await saved).suggestedFilename(), "03.png");
});

test("restoration before the next Post read brings back an unavailable reference without reopening it", async (t) => {
  const { page, env, owner, file, url } = await filePost(t, "换乘图.png");
  await page.goto(url);
  const inspect = page.getByRole("button", { name: "预览换乘图.png" });
  await inspect.waitFor();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/changes",
    async (route) => {
      entered.resolve();
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    const trash = await trashItem(env, owner, { id: file, version: 1 });
    await inspect.click();
    await entered.promise;
    await page.getByText("此内容不可用", { exact: true }).waitFor();
    await restore(env, owner, { ...trash, id: file });
  } finally {
    release.resolve();
  }
  await inspect.waitFor({ timeout: 4000 });
  assert.equal(await page.getByRole("dialog").count(), 0);
});
