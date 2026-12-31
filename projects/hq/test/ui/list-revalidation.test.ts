import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright";
import { folder } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { createSpace } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { colleague } from "../site.ts";
import { open } from "./browser.ts";

async function refresh(page: Page, name: string) {
  const response = page.waitForResponse(`**/api/${name}`);
  await page.clock.fastForward(20000);
  return response;
}

test("a foreground check reuses the displayed Post list only for the same order and content", async (t) => {
  const { page, env, me } = await open(t);
  await publish(env, me, opening("出发日期待定"));
  await page.clock.install();
  await page.goto(env.ORIGIN);
  const first = page.getByRole("link", { name: /出发日期待定/ });
  await first.waitFor();
  assert.equal((await refresh(page, "posts")).status(), 204);
  assert.ok(await first.isVisible());

  await page.getByRole("button", { name: "帖子排列" }).click();
  const reorder = page.waitForResponse("**/api/posts");
  await page.getByRole("button", { name: "最新发布" }).click();
  assert.equal((await reorder).status(), 200);

  await publish(env, me, opening("周六出发"));
  assert.equal((await refresh(page, "posts")).status(), 200);
  await page.getByRole("link", { name: /周六出发/ }).waitFor();
  assert.equal((await refresh(page, "posts")).status(), 204);
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("Drive refreshes keep the current Folder and recover changes after a lost response", async (t) => {
  const { page, env, me } = await open(t);
  const space = "commons";
  const parent = await folder(env, me, { space, name: "录音" });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const root = page.getByRole("link", { name: "录音", exact: true });
  await root.waitFor();
  assert.equal((await refresh(page, "drive")).status(), 204);

  const enter = page.waitForResponse("**/api/drive");
  await root.click();
  assert.equal((await enter).status(), 200);
  await page.getByRole("navigation", { name: "当前位置" }).getByText("录音").waitFor();
  await folder(env, me, { space, parent: parent.id, name: "周五" });
  await page.route("**/api/drive", (route) => route.abort("connectionreset"), { times: 1 });
  await page.clock.fastForward(20000);
  await page.getByRole("alert").filter({ hasText: /网络/ }).waitFor();

  const online = page.waitForResponse("**/api/drive");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  assert.equal((await online).status(), 200);
  await page.getByRole("link", { name: "周五" }).waitFor();
  assert.equal((await refresh(page, "drive")).status(), 204);
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("a directory check requires a marked response and retains search on changes", async (t) => {
  const { page, env, me, messages } = await open(t);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/members`);
  const query = page.getByRole("searchbox");
  await query.fill("李澄");
  await page.getByText("没有找到成员。").waitFor();
  assert.equal((await refresh(page, "directory")).status(), 204);

  await page.route(
    "**/api/directory",
    (route) => route.fulfill({ status: 204, headers: { "X-HQ-Scope": "match" } }),
    { times: 1 },
  );
  await refresh(page, "directory");
  await page
    .getByRole("alert")
    .filter({ hasText: /服务暂时不可用/ })
    .waitFor();

  await colleague({ env, messages }, me);
  assert.equal((await refresh(page, "directory")).status(), 200);
  await page.getByText("李澄", { exact: true }).waitFor();
  assert.equal(await query.inputValue(), "李澄");
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("tiny payloads and unavailable browser digests still load full Post lists", async (t) => {
  const { page, env, me } = await open(t);
  await page.clock.install();
  await page.goto(env.ORIGIN);
  await page.getByText("还没有帖子。").waitFor();
  const empty = await refresh(page, "posts");
  assert.equal(empty.status(), 200);
  assert.equal(await empty.request().headerValue("X-HQ-List"), null);

  await publish(env, me, opening("原定行程"));
  await refresh(page, "posts");
  await page.getByRole("link", { name: /原定行程/ }).waitFor();
  await page.evaluate(() => {
    crypto.subtle.digest = async () => {
      throw new DOMException("Digest unavailable", "NotSupportedError");
    };
  });
  await publish(env, me, opening("最新行程"));
  assert.equal((await refresh(page, "posts")).status(), 200);
  await page.getByRole("link", { name: /最新行程/ }).waitFor();
});

test("a matching background directory check completes a pending private Space review", async (t) => {
  const setup = await open(t);
  const { page, env, me } = setup;
  const writer = await colleague(setup, me);
  const { id } = await createSpace(env, me, { name: "选片" });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "改为私密空间" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "核对名单" }).click();
  await publish(env, writer, opening("新底片", id));

  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/directory",
    async (route) => {
      const response = await route.fetch();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const confirm = dialog.getByRole("button", { name: "确认改为私密空间" });
  try {
    const pending = page.waitForRequest("**/api/directory");
    await confirm.click();
    await pending;
    assert.ok(await confirm.isDisabled());
    assert.equal((await refresh(page, "directory")).status(), 204);
    await dialog.getByText(/名单已更新/).waitFor();
    await dialog.getByText("李澄", { exact: true }).waitFor();
    assert.ok(await confirm.isEnabled());
  } finally {
    release.resolve();
  }
});
