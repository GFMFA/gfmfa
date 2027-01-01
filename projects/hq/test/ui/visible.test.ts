import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator } from "playwright";
import { editProfile } from "../../src/directory.ts";
import { folder } from "../../src/drive.ts";
import { publish, revise } from "../../src/posts.ts";
import { attachmentBlock, opening } from "../post-data.ts";
import { google, png, sendUpload, stored } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { open, session, visit } from "./browser.ts";

async function attachment(env: Awaited<ReturnType<typeof visit>>["env"], me: string, name: string) {
  return attachmentBlock((await sendUpload(env, me, name, png, { kind: "attachment" })).handle);
}

async function reachPhoto(
  { env, page }: Awaited<ReturnType<typeof visit>>,
  path: string,
  target: Locator,
  name: string,
) {
  let received = false;
  page.on("response", (response) => {
    if (
      response.request().resourceType() === "image" &&
      new URL(response.url()).origin === env.MEDIA_ORIGIN
    )
      received = true;
  });
  await page.goto(env.ORIGIN + path);
  await target.waitFor();
  await page.waitForLoadState("networkidle");
  assert.ok(await target.evaluate((element) => element.getBoundingClientRect().top > innerHeight));
  assert.equal(received, false, "a distant image was transferred before scrolling");

  await target.scrollIntoViewIfNeeded();
  const image = page.getByRole("img", { name, exact: true });
  await image.evaluate((element) => (element as HTMLImageElement).decode());
}

// #107, Drive and media transfer. On a phone, 48 folders put the first photo
// well below the initial screen. Browsing those folders should cost no image data.
test("the Drive grid defers a distant photo until the member scrolls toward it", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const me = await bootstrap(env, messages);
  google(t);
  for (let i = 1; i <= 48; i++) await folder(env, me, { space: "commons", name: `外采 ${i}` });
  await stored(env, me, "渡口.png", png);
  await session(page, env.ORIGIN, me);
  const photo = page.getByRole("button", { name: "预览渡口.png" });
  await reachPhoto(setup, "/?tab=drive&layout=grid", photo, "渡口.png");
});

// #107, identity and media transfer. Only the author at the end has an avatar.
test("a distant reply's avatar loads when the reader reaches the author", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const me = await bootstrap(env, messages);
  const author = await colleague(setup, me);
  google(t);
  await sendUpload(env, author, "头像.png", png, { kind: "avatar" });
  const { post } = await publish(env, me, opening("第一次外采"));
  await publish(env, me, { ...opening("远处是船笛，近处是桥下的脚步声。".repeat(90)), post });
  await publish(env, author, { ...opening("我听到了。"), post });
  await session(page, env.ORIGIN, me);
  const name = page.getByText("李澄", { exact: true });
  await reachPhoto(setup, `/?post=${post}`, name, "李澄的头像");
});

test("a first avatar added after its Post scrolls away waits for the reader to return", async (t) => {
  const setup = await open(t, true);
  const { env, page, me } = setup;
  const author = await colleague(setup, me);
  google(t);
  for (let i = 0; i < 16; i++) await publish(env, me, opening(`外采记录 ${i}`));
  await publish(env, author, opening("渡口集合"));
  let requested = false;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/mediaCode")) requested = true;
  });
  await page.clock.install();
  await page.goto(env.ORIGIN);
  const row = page.getByRole("link", { name: /渡口集合/ });
  await row.getByText("李澄", { exact: true }).waitFor();
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: /外采记录 0/ }).scrollIntoViewIfNeeded();
  assert.ok(await row.evaluate((el) => el.getBoundingClientRect().bottom < 0));

  await sendUpload(env, author, "头像.png", png, { kind: "avatar" });
  await editProfile(env, author, { profileVersion: 1, displayName: "青禾", bio: "", contacts: "" });
  await page.clock.fastForward(30000);
  await row.getByText("青禾", { exact: true }).waitFor();
  assert.equal(requested, false, "the offscreen avatar started a media session on refresh");

  await row.scrollIntoViewIfNeeded();
  await row.getByAltText("青禾的头像").evaluate((el: HTMLImageElement) => el.decode());
  assert.equal(requested, true);
});

// #107, refreshing in place. https://playwright.dev/docs/api/class-route#route-abort
test("the Post list shows a replacement photo after the first preview failed", async (t) => {
  const { env, page, me } = await open(t, true);
  google(t);
  const { entry } = await publish(env, me, {
    ...opening(""),
    blocks: [await attachment(env, me, "河面.png")],
  });
  await page.clock.install();
  const media = `${env.MEDIA_ORIGIN}/**`;
  await page.route(media, (route) =>
    route.request().resourceType() === "image" ? route.abort("connectionreset") : route.continue(),
  );
  await page.goto(env.ORIGIN);
  await page
    .getByRole("link", { name: /河面\.png/ })
    .getByText("暂无预览")
    .waitFor();
  await page.unroute(media);
  await revise(env, me, { id: entry, version: 1, blocks: [await attachment(env, me, "船头.png")] });
  await page.clock.fastForward(30000);
  const link = page.getByRole("link", { name: /船头\.png/ });
  await link.waitFor();
  const image = link.locator("img");
  await image.evaluate((element) => (element as HTMLImageElement).decode());
  assert.ok(await image.isVisible());
});

test("the composer defers distant local photos without delaying their uploads", async (t) => {
  const { env, page } = await open(t, true);
  google(t);
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "发新帖", exact: true }).click();
  const photos = Array.from({ length: 8 }, (_, i) => ({
    name: `渡口${i + 1}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(png),
  }));
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photos);
  await page.getByRole("button", { name: "预览", exact: true, disabled: false }).waitFor();
  await page.getByAltText("渡口1.png").evaluate((image: HTMLImageElement) => image.decode());

  const last = page.getByText("渡口8.png", { exact: true });
  assert.ok(await last.evaluate((element) => element.getBoundingClientRect().top > innerHeight));
  const image = page.getByAltText("渡口8.png");
  assert.equal(await image.count(), 0, "the last photo loaded before scrolling");
  await last.scrollIntoViewIfNeeded();
  await image.evaluate((element: HTMLImageElement) => element.decode());
});

// #107, stable geometry while editing. Let the real media origin answer after the form opens.
test("the filename stays in place when a photo appears in the editor", async (t) => {
  const { env, page, me } = await open(t, true);
  google(t);
  const { post } = await publish(env, me, {
    ...opening(""),
    blocks: [await attachment(env, me, "河面.png")],
  });
  const release = Promise.withResolvers<void>();
  await page.route(`${env.MEDIA_ORIGIN}/**`, async (route) => {
    await release.promise;
    await route.continue();
  });
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "保存修改" }) });
  const filename = form.getByText("河面.png", { exact: true });
  let before: number;
  try {
    await page.goto(`${env.ORIGIN}/?post=${post}`);
    await page.getByRole("button", { name: "主帖操作" }).click();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    before = await filename.evaluate((element) => element.getBoundingClientRect().x);
  } finally {
    release.resolve();
  }
  const image = form.getByRole("img", { name: "河面.png" });
  await image.evaluate((element) => (element as HTMLImageElement).decode());
  assert.equal(await filename.evaluate((element) => element.getBoundingClientRect().x), before);
});
