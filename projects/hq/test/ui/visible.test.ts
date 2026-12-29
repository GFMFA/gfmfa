import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator } from "playwright";
import { folder } from "../../src/drive.ts";
import { publish, revise } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { app, google, png, stored, upload } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { session, visit } from "./browser.ts";

async function sendPhoto(
  client: ReturnType<typeof app>,
  name: string,
  kind: "avatar" | "attachment",
) {
  const file = { ...upload(name, png), kind };
  const begin = await client.post("begin", file);
  if (!begin.ok) throw new Error(await begin.text());
  const sent = await client.put(file.id, `bytes 0-${png.length - 1}/${png.length}`, png);
  if (!sent.ok) throw new Error(await sent.text());
  return sent.json<{ handle: string }>();
}

async function attachment(client: ReturnType<typeof app>, name: string) {
  const { handle } = await sendPhoto(client, name, "attachment");
  return { id: crypto.randomUUID(), type: "attachment", schemaVersion: 1, data: { handle } };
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
  await sendPhoto(app(env, author), "头像.png", "avatar");
  const { post } = await publish(env, me, opening("第一次外采"));
  await publish(env, me, { ...opening("远处是船笛，近处是桥下的脚步声。".repeat(90)), post });
  await publish(env, author, { ...opening("我听到了。"), post });
  await session(page, env.ORIGIN, me);
  const name = page.getByText("李澄", { exact: true });
  await reachPhoto(setup, `/?post=${post}`, name, "李澄的头像");
});

// #107, refreshing in place. https://playwright.dev/docs/api/class-route#route-abort
test("the Post list shows a replacement photo after the first preview failed", async (t) => {
  const { env, messages, page } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const client = app(env, me);
  const { entry } = await publish(env, me, {
    ...opening(""),
    blocks: [await attachment(client, "河面.png")],
  });
  await session(page, env.ORIGIN, me);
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
  await revise(env, me, { id: entry, version: 1, blocks: [await attachment(client, "船头.png")] });
  await page.clock.fastForward(30000);
  const link = page.getByRole("link", { name: /船头\.png/ });
  await link.waitFor();
  const image = link.locator("img");
  await image.evaluate((element) => (element as HTMLImageElement).decode());
  assert.ok(await image.isVisible());
});

// #107, stable geometry while editing. Let the real media origin answer after the form opens.
test("the filename stays in place when a photo appears in the editor", async (t) => {
  const { env, messages, page } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const { post } = await publish(env, me, {
    ...opening(""),
    blocks: [await attachment(app(env, me), "河面.png")],
  });
  await session(page, env.ORIGIN, me);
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
