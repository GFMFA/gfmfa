import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../src/index.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, leave } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { google, png, stored } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, colorsAt, session, visit } from "./browser.ts";

// #104. The Space picker stays in the top bar. The next page is full-width.
test("a phone can create a private Space and switch between it and Commons", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const link = (name: string) => page.getByRole("link", { name, exact: true });
  await page.getByRole("button", { name: /^空间，/ }).tap();
  await link("全部空间").tap();
  await button("创建空间").tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("空间名称").fill("筹备小组");
  await dialog.getByLabel("私密", { exact: true }).check();
  await dialog.getByText(/只有.*成员/).waitFor();
  await dialog.getByRole("button", { name: "创建", exact: true }).tap();
  await page.getByRole("heading", { name: "筹备小组", exact: true }).waitFor();
  await capture(page, "space-mobile");
  await page.getByRole("button", { name: /^空间，/ }).tap();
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
  const orgAdmin = await bootstrap(env, messages);
  await createSpace(env, orgAdmin, { name: "联展" });
  await session(page, env.ORIGIN, orgAdmin);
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
  await createSpace(env, orgAdmin, { name: "茶室" });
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
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const peer = await colleague(setup, orgAdmin, "new@example.org", "陈青");
  const room = await createSpace(env, orgAdmin, { name: "轮值" });
  await publish(env, writer, opening("器材清单", room.id));
  await session(page, env.ORIGIN, orgAdmin);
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
test("an Org Admin disposes of an orphan without seeing the Space name", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const room = await createSpace(env, writer, { name: "保密名册", private: true });
  await leave(env, writer, { ...room, confirm: true });
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByRole("link", { name: "无成员空间" }).click();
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
  const orgAdmin = await bootstrap(env, messages);
  google(t);
  await stored(env, orgAdmin, "样图.png", png);
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(`${env.ORIGIN}/?tab=manage`);
  await page.getByRole("heading", { name: "空间概况" }).waitFor();
  await page.getByText(/已用空间\s*68 字节/).waitFor();
  await capture(page, "space-usage");
});

// #104 Scheme A. Sample only the untouched margin behind the link text.
// The specified blue at 6% over white is approximately RGB(241,244,251).
test("rail tint follows the pointer, clears on leave and retains a visible keyboard target", async (t) => {
  const { page, env, messages } = await visit(t);
  const orgAdmin = await bootstrap(env, messages);
  await createSpace(env, orgAdmin, { name: "同事", private: true });
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(env.ORIGIN);
  const rail = page.getByRole("navigation", { name: "常用空间" });
  const next = rail.getByRole("link", { name: "同事" });
  const all = rail.getByRole("link", { name: "全部空间" });
  const box = await next.boundingBox();
  assert.ok(box);
  const color = async () => (await colorsAt(next, box.width - 12))[0];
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
  assert.ok(await all.evaluate((el) => el === document.activeElement));
  // #107: 2 px of clear space between the target and the 2 px cobalt focus ring.
  assert.deepEqual(await colorsAt(all, -4, 4), [
    [25, 71, 181],
    [25, 71, 181],
    [255, 255, 255],
    [255, 255, 255],
  ]);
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

// #107: the phone's Space picker carries the same context as the desktop header.
test("the mobile top bar names the open Space before and after switching", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  const room = await createSpace(env, member, { name: "展览筹备", private: true });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/s/${room.id}`);
  const bar = page.getByRole("banner");
  const picker = bar.getByRole("button", { name: /^空间/ });
  assert.match(await picker.innerText(), /展览筹备/);
  await picker.tap();
  await bar.getByRole("link", { name: "广场" }).tap();
  await page.getByRole("heading", { name: "广场", exact: true }).waitFor();
  assert.match(await picker.innerText(), /广场/);
});

// Coherent mobile framing: header aligns to the elevated sheet's outer edge like desktop.
test("the mobile identity follows the reading margin without shrinking navigation targets", async (t) => {
  const { env, page, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  const bar = page.getByRole("banner");
  const sheet = await page.getByRole("main").boundingBox();
  const heading = await page.getByRole("heading", { name: "广场" }).boundingBox();
  const home = await bar.getByRole("link", { name: "样例 HQ" }).boundingBox();
  assert.ok(sheet && heading && home);
  assert.ok(Math.abs(sheet.x - home.x) < 1.5, JSON.stringify({ sheet, home }));
  assert.ok(heading.x > sheet.x && heading.x > 16, JSON.stringify({ sheet, heading }));
  // Architectural registration marks stay visible around the sheet on mobile.
  const marks = page.locator(".workspace .points i");
  assert.equal(await marks.count(), 4);
  for (const mark of await marks.all()) {
    const box = await mark.boundingBox();
    assert.ok((await mark.isVisible()) && box && box.width > 0 && box.height > 0);
  }
  for (const link of await bar.getByRole("link").all()) {
    const box = await link.boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, JSON.stringify(box));
  }
});

// #107: a tablet without hover still needs to distinguish two private Spaces.
test("the folded rail distinguishes private Spaces without a hover tooltip", async (t) => {
  const { env, page, messages } = await visit(t, true);
  await page.setViewportSize({ width: 960, height: 740 });
  const member = await bootstrap(env, messages);
  for (const name of ["印刷", "外拍"]) await createSpace(env, member, { name, private: true });
  await session(page, env.ORIGIN, member);
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "收起" }).tap();
  const rail = page.getByRole("navigation", { name: "常用空间" });
  const print = rail.getByRole("link", { name: "印刷" });
  const outside = rail.getByRole("link", { name: "外拍" });
  assert.notEqual(await print.innerText(), await outside.innerText());
  await outside.tap();
  await page.getByRole("heading", { name: "外拍" }).waitFor();
});

// #107: at narrow phone widths the Member should see both short names, including HQ.
test("the narrow top bar fits a short Organization and current Space", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await page.setViewportSize({ width: 320, height: 720 });
  const member = await bootstrap(env, messages);
  const room = await createSpace(env, member, { name: "展览筹备" });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/s/${room.id}`);
  const bar = page.getByRole("banner");
  for (const label of ["样例 HQ", "展览筹备"]) {
    const fits = await bar
      .getByText(label, { exact: true })
      .filter({ visible: true })
      .evaluate((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return text.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1;
      });
    assert.ok(fits, label);
  }
});

// #103 aligns the primary action with the Space name. #104 requires touch height.
test("Space actions stay next to a short heading on a narrow phone", async (t) => {
  const { env, page, messages } = await visit(t, true);
  await page.setViewportSize({ width: 320, height: 720 });
  const member = await bootstrap(env, messages);
  const room = await createSpace(env, member, { name: "展览筹备" });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/s/${room.id}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("关注").tap();
  const title = await page.getByRole("heading", { name: "展览筹备" }).boundingBox();
  assert.ok(title);
  for (const name of ["取消关注", "发新帖"]) {
    const action = await button(name).boundingBox();
    assert.ok(
      action && action.height >= 44 && action.y <= title.y && action.x + action.width <= 320,
      name,
    );
  }
});

// Adjacent hover fills leave the same breathing room as the rail's 4 px gap.
test("consecutive Post hover fills leave a visible gap", async (t) => {
  const { env, messages, page } = await visit(t);
  const author = await bootstrap(env, messages);
  await publish(env, author, opening("渡口"));
  await publish(env, author, opening("早市"));
  await session(page, env.ORIGIN, author);
  await page.goto(env.ORIGIN);
  const links = page
    .getByRole("main")
    .getByRole("link")
    .filter({ hasText: /渡口|早市/ });
  await links.last().waitFor();
  const first = await links.first().boundingBox();
  const second = await links.last().boundingBox();
  assert.ok(first && second);
  const midpoint = (first.y + first.height + second.y) / 2;
  for (const [index, box] of [first, second].entries()) {
    const link = links.nth(index);
    const gap = () =>
      colorsAt(
        link,
        box.width / 2,
        1,
        midpoint - (box.y + box.height / 2) + (index === 0 ? -1.5 : 1.5),
      );
    await page.mouse.move(0, 0);
    const normal = await colorsAt(link, box.width / 2);
    const edge = await gap();
    await link.hover();
    assert.notDeepEqual(await colorsAt(link, box.width / 2), normal);
    assert.deepEqual(await gap(), edge);
  }
});

// #107: reduced motion removes scaling without losing press feedback.
test("the primary action retains static press feedback with reduced motion", async (t) => {
  const { page, env, messages } = await visit(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  const create = page.getByRole("button", { name: "发新帖", exact: true });
  await create.hover();
  const resting = await colorsAt(create, 6);
  const bounds = await create.boundingBox();
  await page.mouse.down();
  assert.notDeepEqual(await colorsAt(create, 6), resting);
  assert.deepEqual(await create.boundingBox(), bounds);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  assert.equal(await page.getByRole("dialog").count(), 0);
});

// #107: plain controls need a visible response even when scaling is disabled.
test("plain links and switches show a static pressed state without navigating on cancel", async (t) => {
  const { page, env, messages } = await visit(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  for (const target of [
    page.getByRole("link", { name: "成员", exact: true }),
    page.getByRole("button", { name: "网盘", exact: true }),
  ]) {
    await target.hover();
    const resting = await colorsAt(target, 1);
    await page.mouse.down();
    assert.notDeepEqual(await colorsAt(target, 1), resting);
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  await page.getByRole("button", { name: "帖子", pressed: true, exact: true }).waitFor();
});

// #107: the first visit may lose its connection before either UI or data arrives.
test("an offline tab change can be retried at the same Space after reconnecting", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const space = await createSpace(env, me, { name: "渡口接力", private: true });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/s/${space.id}`);
  const drive = page.getByRole("button", { name: "网盘", exact: true });
  await drive.waitFor();
  await page.context().setOffline(true);
  try {
    await drive.tap();
    await page.getByRole("alert").getByRole("button", { name: "重试" }).waitFor({ timeout: 3000 });
  } finally {
    await page.context().setOffline(false);
  }
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByRole("heading", { name: "渡口接力", exact: true }).waitFor();
  await page.getByRole("link", { name: "网盘首页", exact: true }).waitFor();
});

// #107 stories 14–17. An open and a private Space may have the same name.
test("Members can distinguish Spaces of the same name and open the intended one", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  await createSpace(env, me, { name: "候选名单", description: "向大家征集作品" });
  const jury = await createSpace(env, me, {
    name: "候选名单",
    description: "核对落款",
    private: true,
  });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/spaces`);
  const main = page.getByRole("main");
  await main.getByText("候选名单", { exact: true }).first().waitFor();
  assert.match(await main.innerText(), /向大家征集作品/);
  const choice = main.getByRole("link", { name: /候选名单.*私密.*核对落款/ });
  await choice.tap();
  await page.getByRole("heading", { name: "候选名单" }).waitFor();
  assert.equal(new URL(page.url()).pathname, `/s/${jury.id}`);
});

// #107. Two Post lists reached from different points in history can use different orders.
test("Back across Space tabs restores the original list order", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  await publish(env, lead, opening("共听会"));
  await session(page, env.ORIGIN, lead);
  await page.goto(env.ORIGIN);
  const action = (name: string) => page.getByRole("button", { name, exact: true });
  const order = action("帖子排列");
  await order.tap();
  await action("最新发布").tap();
  await action("网盘").tap();
  await page.getByRole("link", { name: "网盘首页" }).waitFor();
  await action("帖子").tap();
  await order.tap();
  await action("最近活跃").tap();
  await page.goBack();
  await page.getByRole("link", { name: "网盘首页" }).waitFor();
  await page.goBack();
  await page.getByRole("link", { name: /共听会/ }).waitFor();
  assert.match(await order.innerText(), /最新发布/);
});

// #107. A complete tap cannot show the state while the finger is still down.
// https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-dispatchTouchEvent
test("a cancelled touch releases the Space tab without changing the selection", async (t) => {
  const { env, page, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  const drive = page.getByRole("button", { name: "网盘", exact: true });
  const box = await drive.boundingBox();
  assert.ok(box);
  const idle = await colorsAt(drive, 6);
  const browser = await page.context().newCDPSession(page);
  await browser.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  assert.notDeepEqual(await colorsAt(drive, 6), idle);
  await browser.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  assert.deepEqual(await colorsAt(drive, 6), idle);
  assert.equal(
    await page.getByRole("button", { name: "帖子", exact: true, pressed: true }).count(),
    1,
  );
});
