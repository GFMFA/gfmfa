import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../src/index.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, leave } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { google, png, stored } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

// #104. The Space picker stays in the top bar. The next page is full-width.
test("a phone can create a private Space and switch between it and Commons", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const link = (name: string) => page.getByRole("link", { name, exact: true });
  await button("空间").tap();
  await link("全部空间").tap();
  await button("创建空间").tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("空间名称").fill("筹备小组");
  await dialog.getByLabel("私密", { exact: true }).check();
  await dialog.getByText(/只有.*成员/).waitFor();
  await dialog.getByRole("button", { name: "创建", exact: true }).tap();
  await page.getByRole("heading", { name: "筹备小组", exact: true }).waitFor();
  await capture(page, "space-mobile");
  await button("空间").tap();
  await link("广场").tap();
  await page.getByRole("heading", { name: "广场", exact: true }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "筹备小组", exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

// #107 reversible actions. Chromium is genuinely offline for the failed write.
// https://playwright.dev/docs/api/class-browsercontext#browser-context-set-offline
test("offline follow rolls back and retries into the visible rail", async (t) => {
  const { page, env, messages } = await visit(t);
  const admin = await bootstrap(env, messages);
  await createSpace(env, admin, { name: "联展" });
  await session(page, env.ORIGIN, admin);
  await page.goto(`${env.ORIGIN}/spaces`);
  const follow = page.getByRole("button", { name: "关注", exact: true });
  await follow.waitFor();
  await page.context().setOffline(true);
  await follow.click();
  await page.getByRole("alert").waitFor();
  assert.ok(await follow.isVisible());
  const rail = page.getByRole("navigation", { name: "常用空间" });
  assert.equal(await rail.getByText("联展").count(), 0);
  // An older snapshot can arrive after the new follow was acknowledged.
  await createSpace(env, admin, { name: "茶室" });
  const held = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route(
    "**/api/home",
    async (route) => {
      const req = route.request();
      const stale = await worker.fetch(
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
        status: stale.status,
        headers: Object.fromEntries(stale.headers),
        body: await stale.text(),
      });
    },
    { times: 1 },
  );
  await page.context().setOffline(false);
  await held.promise;
  await page.getByRole("button", { name: "重试" }).click();
  await page.getByRole("button", { name: "取消关注", exact: true, disabled: false }).waitFor();
  deliver.resolve();
  await page.getByRole("link", { name: "茶室" }).waitFor();
  assert.equal(await rail.getByText("联展").count(), 1);
  await rail.getByText("联展").click();
  await page.getByRole("heading", { name: "联展", exact: true }).waitFor();
  await page.getByRole("button", { name: "取消关注" }).click();
  await rail.getByText("联展").waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "联展", exact: true }).waitFor();
});

// #98, #102 and #107. Manage private access where it applies.
test("a Space Manager adds a colleague, hands over and sees the archive freeze", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const first = await bootstrap(env, messages);
  await colleague(setup, first);
  const space = await createSpace(env, first, { name: "排版间", private: true });
  await session(page, env.ORIGIN, first);
  await page.goto(`${env.ORIGIN}/s/${space.id}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("管理").click();
  await button("添加成员").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("searchbox").fill("lc");
  await dialog.getByRole("button", { name: /李澄/ }).click();
  await button("确认添加").click();
  await button("设李澄为空间负责人").click();
  await button("确认设置").click();
  await page.getByText("李澄", { exact: true }).last().waitFor();
  await button("归档空间").click();
  await button("确认归档").click();
  await page.getByText("已归档", { exact: true }).waitFor();
  assert.equal(await button("添加成员").count(), 0);
  await button("辞去空间负责人").click();
  await button("确认辞去").click();
  await dialog.waitFor({ state: "detached" });
  await button("辞去空间负责人").waitFor({ state: "detached" });
  assert.equal(await button("取消归档").count(), 0);
  await button("退出空间").waitFor();
  await capture(page, "space-archive");
});

// #98 and ADR 0017. New work can change the warning while the dialog is open.
test("the private conversion dialog shows a changed exclusion before a second decision", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const admin = await bootstrap(env, messages);
  const writer = await colleague(setup, admin);
  const peer = await colleague(setup, admin, "new@example.org", "陈青");
  const room = await createSpace(env, admin, { name: "轮值" });
  await publish(env, writer, opening("器材清单", room.id));
  await session(page, env.ORIGIN, admin);
  await page.goto(`${env.ORIGIN}/s/${room.id}?tab=manage`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("改为私密空间").click();
  const box = page.getByRole("checkbox", { name: "添加李澄" });
  assert.ok(await box.isChecked());
  await box.uncheck();
  await button("核对名单").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/未添加到私密空间的成员/).waitFor();
  await dialog.getByText(/李澄/).waitFor();
  await publish(env, peer, opening("新器材", room.id));
  await button("确认改为私密空间").click();
  await dialog.getByText(/陈青/).waitFor();
  await dialog.getByText(/名单已更新/).waitFor();
  await capture(page, "convert-warning");
  await button("确认改为私密空间").click();
  await page.getByText("私密", { exact: true }).waitFor();
});

// #100. The blind flow must identify a target without naming its Space.
test("an administrator disposes of an orphan without seeing the Space name", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const admin = await bootstrap(env, messages);
  const writer = await colleague(setup, admin);
  const room = await createSpace(env, writer, { name: "保密名册", private: true });
  await leave(env, writer, { ...room, confirm: true });
  await session(page, env.ORIGIN, admin);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByText(room.id, { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /保密名册/);
  await page.getByRole("button", { name: "永久删除无成员空间" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(room.id, { exact: true }).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /保密名册/);
  assert.ok(
    await dialog
      .getByRole("button", { name: "取消" })
      .evaluate((el) => document.activeElement === el),
  );
  await dialog.getByRole("button", { name: "确认永久删除" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByText(room.id, { exact: true }).waitFor({ state: "detached" });
});

// #107. Logical usage belongs on the Space overview, separate from provider capacity.
test("the steward can see storage usage on the management page", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const admin = await bootstrap(env, messages);
  google(t);
  await stored(env, admin, "样图.png", png);
  await session(page, env.ORIGIN, admin);
  await page.goto(`${env.ORIGIN}/?tab=manage`);
  await page.getByRole("heading", { name: "空间概况" }).waitFor();
  await page.getByText(/已用空间\s*68 字节/).waitFor();
  await capture(page, "space-usage");
});

// #104 Scheme A. Sample only the untouched margin behind the link text.
// The specified blue at 6% over white is approximately RGB(241,244,251).
test("rail tint follows the pointer, clears on leave and retains a visible keyboard target", async (t) => {
  const { page, env, messages } = await visit(t);
  const admin = await bootstrap(env, messages);
  await createSpace(env, admin, { name: "同事", private: true });
  await session(page, env.ORIGIN, admin);
  await page.goto(env.ORIGIN);
  const rail = page.getByRole("navigation", { name: "常用空间" });
  const next = rail.getByRole("link", { name: "同事" });
  const all = rail.getByRole("link", { name: "全部空间" });
  async function color() {
    const image = await next.screenshot({ animations: "disabled" });
    return page.evaluate(
      async (raw) => {
        const bitmap = await createImageBitmap(
          new Blob([new Uint8Array(raw)], { type: "image/png" }),
        );
        const ctx = new OffscreenCanvas(1, 1).getContext("2d");
        if (!ctx) throw new Error("Canvas unavailable");
        ctx.drawImage(bitmap, bitmap.width - 12, Math.floor(bitmap.height / 2), 1, 1, 0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
      },
      [...image],
    );
  }
  await all.hover();
  await next.hover();
  const active = await color();
  assert.ok(
    active.every((channel, i) => Math.abs(channel - [241, 244, 251][i]) <= 1),
    active.join(","),
  );
  await page.mouse.move(1, 1);
  assert.deepEqual(await color(), [255, 255, 255]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await next.focus();
  await page.keyboard.press("Tab");
  assert.ok(
    await all.evaluate(
      (el) => el === document.activeElement && getComputedStyle(el).outlineStyle === "solid",
    ),
  );
  await capture(page, "rail-focus");
});

// https://playwright.dev/docs/api/class-route#route-abort
// #107. A missing response is not evidence that a write was rejected.
test("a lost follow response reconciles the rail with the authoritative result", async (t) => {
  const { page, env, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  await createSpace(env, lead, { name: "联展" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/spaces`);
  const finished = Promise.withResolvers<void>();
  await page.route(
    "**/api/follow",
    async (route) => {
      const message = route.request();
      const committed = await worker.fetch(
        new Request(message.url(), {
          method: message.method(),
          headers: await message.allHeaders(),
          body: message.postData(),
        }),
        env,
      );
      assert.ok(committed.ok);
      await route.abort("connectionreset");
      finished.resolve();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "关注", exact: true }).click();
  await finished.promise;
  const active = page.getByRole("button", { name: "取消关注", exact: true, disabled: false });
  await active.waitFor();
  await page.getByRole("navigation", { name: "常用空间" }).getByText("联展").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
});
