import assert from "node:assert/strict";
import { test } from "node:test";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { bootstrap } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

// #107: a failed attempt to open a cold composer must not strand the Member.
test("an offline cold composer keeps its escape path and the last saved draft", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  await session(page, env.ORIGIN, me);
  await page.goto(env.ORIGIN);
  const create = page.getByRole("button", { name: "发新帖", exact: true });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await create.tap();
  await editor.fill("还缺片尾署名。");
  await page.keyboard.press("Escape");
  // Disable the network cache across documents, keeping the Member's saved draft.
  await page.route("**/*", (route) => route.continue());
  await page.reload();
  await create.waitFor();
  await page.context().setOffline(true);
  try {
    await create.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "发新帖" });
    await dialog.getByRole("alert").waitFor({ timeout: 3200 });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await create.evaluate((el) => el === document.activeElement));
  } finally {
    await page.context().setOffline(false);
  }
  await page.reload();
  await create.tap();
  await editor.waitFor();
  assert.equal(await editor.innerText(), "还缺片尾署名。");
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
  const { post } = await publish(env, orgAdmin, opening("集合地点"));
  await publish(env, orgAdmin, { ...opening("桥头见"), post });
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
  await row.getByText(/最后回复/).waitFor();
  unblock = Promise.withResolvers<void>();
  started = Promise.withResolvers<void>();
  try {
    await page.getByRole("button", { name: "帖子排列" }).click();
    await page.getByRole("button", { name: "最新发布" }).click();
    await started.promise;
    await page.clock.fastForward(500);
    assert.ok(await row.isVisible());
    assert.match(await row.innerText(), /最后回复/);
    assert.equal(await loader.count(), 0);
  } finally {
    unblock.resolve();
  }
  await row.getByText(/最后回复/).waitFor({ state: "hidden" });
  assert.ok(await row.isVisible());
});

// #107 stories 55 and 57. https://playwright.dev/docs/api/class-route#route-abort
test("an interrupted application load offers a way back to the original Post", async (t) => {
  const { env, messages, page } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const { post } = await publish(env, me, opening("南岸集合点"));
  await session(page, env.ORIGIN, me);
  await page.route("**/*", (route) =>
    route.request().resourceType() === "script" ? route.abort("connectionreset") : route.continue(),
  );
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const retry = page.getByRole("link", { name: "重新加载" });
  await retry.waitFor();
  await page.unroute("**/*");
  await retry.tap();
  await page.getByRole("article").getByText("南岸集合点").waitFor();
});

// #107 stories 33 and 57. Only one of two replies mentions the market.
test("a pending Table filter never labels the previous count as matches", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  const { post } = await publish(env, member, opening("周六去哪里？"));
  for (const text of ["早市", "码头"]) await publish(env, member, { ...opening(text), post });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  const results = page.getByRole("table", { name: "本帖回复" });
  await results.getByText("码头").waitFor();
  const filter = page.getByRole("searchbox", { name: "筛选本帖回复" });
  const held = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route("**/api/readPost", async (route) => {
    held.resolve();
    await deliver.promise;
    await route.continue();
  });
  try {
    await filter.fill("早市");
    await held.promise;
    assert.equal(await page.getByText("2 条回复", { exact: true }).count(), 0);
    await page
      .getByRole("status")
      .filter({ hasText: /正在更新/ })
      .waitFor();
  } finally {
    deliver.resolve();
  }
  await page.getByText("1 条回复", { exact: true }).waitFor();
  assert.ok(await filter.evaluate((el) => document.activeElement === el));
  assert.equal(await results.getByText("码头").count(), 0);
  await results.getByText("早市").waitFor();
});

// #107. Failure after a previous empty search must not claim there are no matches.
test("a failed Table filter keeps its input without reporting an empty result", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  const { post } = await publish(env, member, opening("想去哪儿？"));
  await publish(env, member, { ...opening("早市"), post });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  const filter = page.getByRole("searchbox", { name: "筛选本帖回复" });
  const empty = page.getByText(/没有匹配的回复/);
  await filter.fill("书店");
  await empty.waitFor();
  await page.context().setOffline(true);
  try {
    await filter.fill("早市");
    await page.getByRole("alert").filter({ hasText: /网络/ }).waitFor();
    assert.equal(await page.getByText(/正在更新|没有匹配的回复/).count(), 0);
    assert.equal(await filter.inputValue(), "早市");
  } finally {
    await page.context().setOffline(false);
  }
  const retry = page.getByRole("button", { name: "重试" });
  const resume = Promise.withResolvers<void>();
  await page.route("**/api/readPost", async (route) => {
    await resume.promise;
    await route.continue();
  });
  try {
    await retry.click();
    await page.getByText(/正在更新/).waitFor({ timeout: 2000 });
    assert.equal(await retry.count(), 0);
  } finally {
    resume.resolve();
  }
  await page.getByText("1 条回复", { exact: true }).waitFor();
  await page.getByRole("table").getByText("早市").waitFor();
});
