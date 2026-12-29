import assert from "node:assert/strict";
import { test } from "node:test";
import { lock, publish } from "../../src/posts.ts";
import { erase } from "../../src/trash.ts";
import { opening } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, colorsAt, session, visit } from "./browser.ts";

// #107. Navigate a direct signal and clear the remaining Post explicitly.
test("activity leads to the exact reply and clears only opened or acknowledged Posts", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const root = await publish(env, orgAdmin, { ...opening("进度"), title: "展板" });
  await publish(env, writer, { ...opening("展板已送到"), post: root.post });
  await publish(env, writer, opening("周六来取材料"));
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(`${env.ORIGIN}/`);
  const show = () => page.getByRole("link", { name: /动态/ }).click();
  await show();
  await page.getByRole("heading", { name: "@ 我和回复" }).waitFor();
  await capture(page, "mobile-activity");
  await page
    .getByRole("link", { name: /展板已送到/ })
    .first()
    .click();
  await page.locator("article:focus").filter({ hasText: "展板已送到" }).waitFor();
  await show();
  await page.getByRole("link", { name: /周六来取材料/ }).waitFor();
  assert.equal(await page.getByRole("link", { name: /展板已送到/ }).count(), 0);
  await page.getByRole("button", { name: "标为已读" }).click();
  await page.getByText("没有未读内容。").waitFor();
  await page.reload();
  await page.getByText("没有未读内容。").waitFor();
});

// #107: distinguish identical updates and expose the scope of one read action.
test("activity groups equal replies by Post with a single, explicit read action", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const author = await bootstrap(env, messages);
  const writer = await colleague(setup, author);
  const first = await publish(env, author, { ...opening("水声"), title: "渡口" });
  const second = await publish(env, author, opening("早市"));
  for (const post of [first.post, second.post, first.post])
    await publish(env, writer, { ...opening("明天见"), post });
  await session(page, env.ORIGIN, author);
  await page.goto(`${env.ORIGIN}/activity`);
  await page
    .getByRole("link", { name: /明天见/ })
    .first()
    .waitFor();
  const group = page.getByRole("region", { name: "渡口" });
  assert.equal(await group.getByRole("link", { name: /明天见/ }).count(), 2);
  await group.getByRole("button", { name: "标为已读", exact: true }).tap();
  await page.getByRole("link", { name: "动态，1 条未读" }).waitFor();
  const left = page.getByRole("region", { name: "早市" });
  await left.getByRole("link", { name: /明天见/ }).waitFor();
  assert.equal(await group.count(), 0);
});

// #107: a Post across both kinds of activity has a single read boundary.
test("direct and ambient replies to one Post explain one read action", async (t) => {
  const setup = await visit(t, true);
  const { env, messages, page } = setup;
  const me = await bootstrap(env, messages);
  const a = await colleague(setup, me, "a@example.org", "徐川");
  const b = await colleague(setup, me, "b@example.org", "唐晓");
  const { post } = await publish(env, me, opening("找一位剪辑"));
  const reply = await publish(env, a, { ...opening("我来吧"), post });
  await publish(env, b, { ...opening("我来帮忙"), post, replyTo: reply.entry });
  await publish(env, b, opening("船票已取"));
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/activity`);
  await page.getByRole("link", { name: "动态，3 条未读" }).waitFor();
  await page.getByText("我来帮忙", { exact: true }).waitFor();
  const postGroup = page.getByRole("region", { name: "找一位剪辑" });
  assert.equal(await postGroup.count(), 1);
  await postGroup.getByRole("link", { name: /徐川.*我来吧/ }).waitFor();
  await postGroup.getByRole("link", { name: /唐晓.*我来帮忙/ }).waitFor();
  assert.match(await postGroup.innerText(), /本帖.*其他未读回复/);
  await postGroup.getByRole("button", { name: "标为已读", exact: true }).tap();
  await page.getByRole("link", { name: "动态，1 条未读" }).waitFor();
  await page.getByRole("link", { name: /船票已取/ }).waitFor();
  assert.equal(await postGroup.count(), 0);
});

// #103, #104 and #107. Keep the top bar synchronized after on-demand clearing.
test("the mobile activity badge clears when the Member marks a Post read", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const lead = await bootstrap(env, messages);
  const member = await colleague(setup, lead);
  await publish(env, lead, opening("明天下午三点集合"));
  await session(page, env.ORIGIN, member);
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

// #107: reading a Post can remove that signal. Return to the same part of the list.
test("Back to activity preserves scroll after the opened Post leaves unread", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const author = await bootstrap(env, messages);
  const reader = await colleague(setup, author);
  for (let day = 10; day < 26; day++) await publish(env, author, opening(`散步第 ${day} 天`));
  await session(page, env.ORIGIN, reader);
  await page.setViewportSize({ width: 375, height: 520 });
  await page.goto(`${env.ORIGIN}/activity`);
  const target = page.getByRole("link", { name: /散步第 17 天/ });
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const y = await page.evaluate(() => scrollY);
  await target.tap();
  await page.getByRole("article").getByText("散步第 17 天").waitFor();
  await page.getByRole("link", { name: "动态，15 条未读" }).waitFor();
  await page.goBack();
  await page.getByRole("link", { name: /散步第 18 天/ }).waitFor();
  assert.equal(await target.count(), 0);
  assert.ok(y > 100 && Math.abs((await page.evaluate(() => scrollY)) - y) < 2);
});

// #107: retry acknowledges the original view, not content that arrived while offline.
// https://playwright.dev/docs/api/class-browsercontext#browser-context-set-offline
test("retrying a failed read action leaves newer replies unread", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const author = await bootstrap(env, messages);
  const writer = await colleague(setup, author);
  const { post } = await publish(env, author, opening("渡口集合"));
  await publish(env, writer, { ...opening("我到了"), post });
  await session(page, env.ORIGIN, author);
  await page.goto(`${env.ORIGIN}/activity`);
  const first = page.getByRole("link", { name: /我到了/ });
  await first.waitFor();
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "标为已读", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: /网络/ }).waitFor();
  await publish(env, writer, { ...opening("船来了"), post });
  await page.context().setOffline(false);
  const next = page.getByRole("link", { name: /船来了/ });
  await next.waitFor();
  await page.getByRole("button", { name: "重试" }).click();
  await first.waitFor({ state: "hidden", timeout: 3000 });
  await page.reload();
  await next.waitFor();
  assert.equal(await first.count(), 0);
  assert.equal(await page.getByRole("alert").count(), 0);
});

// #107 navigation states. A current destination remains an actionable link.
test("the current activity link responds to a pointer entering and leaving", async (t) => {
  const { env, page, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/activity`);
  const current = page.getByRole("link", { name: "动态", exact: true });
  await current.waitFor();
  const background = () => colorsAt(current, 1, 8, -10);
  const idle = await background();
  await current.hover();
  assert.notDeepEqual(await background(), idle);
  await page.mouse.move(0, 0);
  assert.deepEqual(await background(), idle);
});

// #107. The lock notice and its reason identify the Post destination.
test("a lock notice names its destination and opens the affected Post", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const steward = await bootstrap(env, messages);
  const author = await colleague(setup, steward);
  const { post } = await publish(env, author, { ...opening("集合名单"), title: "周末外拍" });
  await lock(env, steward, { id: post, locked: true, reason: "报名已经截止。" });
  await session(page, env.ORIGIN, author);
  await page.goto(`${env.ORIGIN}/activity`);
  await page.getByText("没有未读内容。").waitFor();
  const notice = page.getByRole("link", { name: /报名已经截止.*查看帖子/ });
  assert.equal(await notice.count(), 1);
  await notice.click();
  await page.getByRole("heading", { name: "周末外拍" }).waitFor();
});
