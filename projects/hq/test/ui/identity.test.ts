import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright";
import { editProfile } from "../../src/directory.ts";
import { changeEmail } from "../../src/email.ts";
import { invite, revoke } from "../../src/invitations.ts";
import { createSpace } from "../../src/spaces.ts";
import { google, png } from "../provider.ts";
import { bootstrap, codeFor, colleague } from "../site.ts";
import { session, visit } from "./browser.ts";

// #98 and ADR 0016: the familiar display name leads all the way through admission.
test("the same colleague is recognizable from the Space picker through confirmation", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(setup, lead, "print@example.org", "陆青");
  await editProfile(env, peer, {
    profileVersion: 1,
    displayName: "青禾",
    bio: "负责印刷",
    contacts: "",
  });
  const { id } = await createSpace(env, lead, { name: "图册编辑" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "改为私密空间" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /添加青禾.*陆青/ }).check({ timeout: 3500 });
  await dialog.getByRole("button", { name: "核对名单" }).tap();
  assert.match(await dialog.innerText(), /青禾.*陆青/);
  await dialog.getByRole("button", { name: "确认改为私密空间" }).tap();
  await page.getByRole("button", { name: /设青禾.*陆青.*为空间负责人/ }).waitFor();
  assert.match(await page.getByRole("main").innerText(), /青禾\s*陆青/);
  assert.match(await page.getByRole("main").innerText(), /负责印刷/);
});

// ADR 0016: explain who can see and correct the real name only after verification.
test("an invitee checks the verified address and name policy before joining", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  const { link } = await invite(env, lead);
  const address = "new.reader@example.org";
  await page.goto(link);
  const main = page.getByRole("main");
  await page.getByLabel("工作或常用邮箱").fill(address);
  await page.getByRole("button", { name: "获取验证码" }).tap();
  const code = page.getByLabel("邮箱验证码", { exact: true });
  await code.waitFor();
  assert.doesNotMatch(await main.innerText(), /样例|李文/);
  await code.fill(codeFor(messages, address));
  await page.getByRole("button", { name: "验证邮箱" }).tap();
  await page.getByLabel("真实姓名", { exact: true }).waitFor();
  const text = await main.innerText();
  assert.ok(text.includes(address));
  assert.match(text, /真实姓名.*成员可见.*组织管理员/);
  assert.match(text, /留空.*真实姓名/);
});

// #104: changing a mistaken address puts the keyboard back at the address.
test("a keyboard user can replace a mistaken sign-in address immediately", async (t) => {
  const { page, env, messages } = await visit(t);
  await bootstrap(env, messages);
  await page.goto(env.ORIGIN);
  const email = page.getByLabel("工作或常用邮箱");
  await email.fill("mistyped@example.org");
  await email.press("Enter");
  await page.getByRole("button", { name: "更换邮箱" }).press("Enter");
  await email.waitFor();
  await page.keyboard.type("corrected@example.org");
  assert.equal(await email.inputValue(), "corrected@example.org");
});

// #107: the visible recipient must still match the address sent for verification.
// Playwright stalls the real request until continued. No substitute response.
test("a pending sign-in request keeps its submitted address", async (t) => {
  const { page, env, messages } = await visit(t);
  await bootstrap(env, messages);
  const release = Promise.withResolvers<void>();
  await page.route("**/api/requestCode", async (route) => {
    await release.promise;
    await route.continue();
  });
  await page.goto(env.ORIGIN);
  const email = page.getByLabel("工作或常用邮箱");
  await email.fill("first@example.org");
  await email.press("Enter");
  try {
    await page.getByRole("button", { name: "获取验证码", disabled: true }).waitFor();
    await page.keyboard.type("another");
  } finally {
    release.resolve();
  }
  await page.getByLabel("邮箱验证码", { exact: true }).waitFor();
  assert.match(await page.getByRole("main").innerText(), /first@example\.org(?!another)/);
});

// #107: remote edits are visible on a clean form and cannot overwrite work in progress.
test("personal profile follows other devices until this Member starts editing", async (t) => {
  const { page, env, messages } = await visit(t);
  const me = await bootstrap(env, messages);
  await session(page, env.ORIGIN, me);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/me`);
  const bio = page.getByLabel("简介");
  await bio.waitFor();
  const other = (profileVersion: number, displayName: string) =>
    editProfile(env, me, { profileVersion, displayName, bio: displayName, contacts: "" });
  await other(1, "青山");
  await page.clock.fastForward(30000);
  await page.getByRole("link", { name: "个人，青山" }).waitFor();
  assert.equal(await bio.inputValue(), "青山");
  await bio.fill("未提交的介绍");
  await other(2, "林海");
  await page.clock.fastForward(30000);
  await page.getByRole("link", { name: "个人，林海" }).waitFor();
  assert.equal(await bio.inputValue(), "未提交的介绍");
  await page.getByRole("button", { name: "保存资料" }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: /复制改动/ })
    .waitFor();
  assert.equal(await bio.inputValue(), "未提交的介绍");
});

// #107: a failed sign-out belongs with login controls, not the profile editor.
test("an offline sign-out explains the failure next to the sign-out actions", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/me`);
  const leave = page.getByRole("button", { name: "退出当前登录" });
  await leave.waitFor();
  await page.context().setOffline(true);
  await leave.tap();
  const error = page.getByRole("alert");
  await error.waitFor();
  assert.match(await error.innerText(), /网络/);
  const section = await page.getByRole("heading", { name: "登录管理" }).boundingBox();
  const notice = await error.boundingBox();
  assert.ok(section && notice && notice.y >= section.y && notice.y + notice.height <= 812);
});

// #104: the keyboard follows email replacement and returns to the initiating control.
test("changing email keeps keyboard focus in the current step", async (t) => {
  const { page, env, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/me`);
  const start = page.getByRole("button", { name: "更换邮箱", exact: true });
  await start.press("Enter");
  const address = page.getByLabel("新邮箱", { exact: true });
  assert.ok(await address.evaluate((el) => el === document.activeElement));
  await page.keyboard.type("temporary@example.org");
  await page.keyboard.press("Enter");
  const code = page.getByLabel("原邮箱验证码");
  await code.waitFor();
  assert.ok(await code.evaluate((el) => el === document.activeElement));
  await page.getByRole("button", { name: "取消", exact: true }).press("Enter");
  assert.ok(await start.evaluate((el) => el === document.activeElement));
});

// #107: a cancelled attempt cannot present its failure as a new address's error.
test("cancelling an email change discards its previous warning", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/me`);
  const start = page.getByRole("button", { name: "更换邮箱", exact: true });
  const recipient = page.getByLabel("新邮箱", { exact: true });
  await start.tap();
  await recipient.fill(env.OWNER);
  await page.getByRole("button", { name: "获取验证码" }).tap();
  await page.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "取消", exact: true }).tap();
  await start.tap();
  await recipient.waitFor();
  assert.equal(await recipient.inputValue(), "");
  assert.equal(await page.getByRole("alert").count(), 0);
});

// #107: a completed rebind on another device makes this verification form stale.
test("email verification fields close after a rebind on another device", async (t) => {
  const { page, env, messages } = await visit(t);
  const me = await bootstrap(env, messages);
  const address = "updated@example.org";
  await session(page, env.ORIGIN, me);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/me`);
  await page.getByRole("button", { name: "更换邮箱" }).click();
  await page.getByLabel("新邮箱", { exact: true }).fill(address);
  await page.getByRole("button", { name: "获取验证码" }).click();
  const code = page.getByLabel("原邮箱验证码");
  await code.waitFor();
  await changeEmail(env, me, {
    oldCode: codeFor(messages, env.OWNER),
    newCode: codeFor(messages, address),
  });
  await page.clock.fastForward(30000);
  await code.waitFor({ state: "detached", timeout: 3500 });
  await page.getByText(address, { exact: true }).waitFor();
});

async function holdAvatar(page: Page) {
  const release = Promise.withResolvers<void>();
  await page.route("**/upload/*", async (route) => {
    await release.promise;
    await route.continue();
  });
  return release;
}

// #107: completion of an earlier photo upload cannot restore an obsolete display name.
test("a slow avatar upload preserves a later profile save", async (t) => {
  const { page, env, messages } = await visit(t);
  google(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  const release = await holdAvatar(page);
  await page.goto(`${env.ORIGIN}/me`);
  const avatar = page.getByRole("button", { name: "更换头像" });
  try {
    await page
      .getByLabel("上传头像")
      .setInputFiles({ name: "头像.png", mimeType: "image/png", buffer: Buffer.from(png) });
    await page.getByRole("button", { name: /头像/, disabled: true }).waitFor();
    await page.getByLabel("显示名").fill("林海");
    await page.getByRole("button", { name: "保存资料" }).click();
    await page.getByText("已保存资料。").waitFor();
  } finally {
    release.resolve();
  }
  await avatar.waitFor();
  const image = page.getByRole("img", { name: /的头像/ });
  await image.waitFor();
  assert.equal(await image.getAttribute("alt"), "林海的头像");
  assert.ok(await page.getByRole("link", { name: "个人，林海" }).isVisible());
});

// #107: show pending work and preserve the previous avatar on replacement failure.
test("a failed avatar replacement retains the previous visible photo", async (t) => {
  const { page, env, messages } = await visit(t, true);
  google(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/me`);
  const release = await holdAvatar(page);
  const input = page.getByLabel("上传头像");
  try {
    await input.setInputFiles({
      name: "第一张.png",
      mimeType: "image/png",
      buffer: Buffer.from(png),
    });
    await page.getByRole("button", { name: /头像/, disabled: true }).waitFor();
    assert.match(await page.getByRole("main").innerText(), /正在.*头像/);
  } finally {
    release.resolve();
  }
  const photo = page.getByRole("img", { name: "李文的头像" });
  await photo.waitFor();
  const source = await photo.getAttribute("src");
  await input.setInputFiles({
    name: "损坏.png",
    mimeType: "image/png",
    buffer: Buffer.from("无法读取"),
  });
  await page
    .getByRole("alert")
    .filter({ hasText: /重新选择/ })
    .waitFor();
  assert.equal(await photo.getAttribute("src"), source);
  assert.ok(await page.getByRole("button", { name: "更换头像" }).isEnabled());
});

// #107: an invitation can lapse between proving the address and joining.
test("an invitee can check the link again if joining is refused", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  const { id, link } = await invite(env, lead);
  const address = "edition@example.org";
  await page.goto(link);
  await page.getByLabel("工作或常用邮箱").fill(address);
  await page.getByRole("button", { name: "获取验证码" }).tap();
  const code = page.getByLabel("邮箱验证码", { exact: true });
  await code.waitFor();
  await code.fill(codeFor(messages, address));
  await page.getByRole("button", { name: "验证邮箱" }).tap();
  const name = page.getByLabel("真实姓名", { exact: true });
  await name.fill("赵平");
  await revoke(env, lead, id);
  await page.getByRole("button", { name: "完成加入" }).tap();
  await page.getByRole("alert").waitFor();
  assert.equal(await name.inputValue(), "赵平");
  await page.getByRole("link", { name: "重新检查邀请" }).tap({ timeout: 3500 });
  await page.getByText(/邀请已撤销/).waitFor();
  assert.doesNotMatch(
    await page.getByRole("main").innerText(),
    /样例|李文|完成加入|edition@example/,
  );
});

// #107: match each code to the address that actually received it.
test("a pending address change names both recipients beside their codes", async (t) => {
  const { page, env, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  const address = "production.coordination.picture.editor@example.org";
  const release = Promise.withResolvers<void>();
  await page.route("**/api/startChange", async (route) => {
    await release.promise;
    await route.continue();
  });
  await page.goto(`${env.ORIGIN}/me`);
  await page.getByRole("button", { name: "更换邮箱" }).click();
  const email = page.getByLabel("新邮箱", { exact: true });
  await email.fill(address);
  await email.press("Enter");
  try {
    await page.getByRole("button", { name: "获取验证码", disabled: true }).waitFor();
    await page.keyboard.type("another");
    assert.equal(await email.inputValue(), address);
  } finally {
    release.resolve();
  }
  await page.getByLabel("原邮箱验证码").waitFor();
  const main = await page.getByRole("main").innerText();
  assert.ok(main.includes(env.OWNER));
  assert.ok(main.includes(address));
  await page.setViewportSize({ width: 320, height: 640 });
  const recipient = page.getByText(address, { exact: true });
  assert.ok(await recipient.evaluate((el) => el.scrollWidth <= el.clientWidth));
});

// #107: recover from switched codes without starting an email change over again.
test("both email codes can be requested again after the wait", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.clock.install({ time: now });
  await page.goto(`${env.ORIGIN}/me`);
  await page.getByRole("button", { name: "更换邮箱" }).tap();
  const address = "teapot@example.org";
  await page.getByLabel("新邮箱", { exact: true }).fill(address);
  await page.getByRole("button", { name: "获取验证码" }).tap();
  const old = page.getByLabel("原邮箱验证码");
  await old.waitFor();
  await old.fill(codeFor(messages, address));
  await page.getByLabel("新邮箱验证码").fill(codeFor(messages, env.OWNER));
  await page.getByRole("button", { name: "确认更换" }).tap();
  await page
    .getByRole("alert")
    .filter({ hasText: /重新获取/ })
    .waitFor();
  await page.getByRole("button", { name: /秒后可重发/, disabled: true }).waitFor({ timeout: 3500 });
  const received = messages.length;
  t.mock.timers.tick(61000);
  await page.clock.fastForward(61000);
  await page
    .getByRole("button", { name: "重新获取验证码", disabled: false })
    .tap({ timeout: 3500 });
  await page.getByRole("button", { name: /秒后可重发/, disabled: true }).waitFor({ timeout: 3500 });
  const latest = messages.slice(received);
  await old.fill(codeFor(latest, env.OWNER));
  await page.getByLabel("新邮箱验证码").fill(codeFor(latest, address));
  await page.getByRole("button", { name: "确认更换" }).tap();
  await page.getByRole("button", { name: "更换邮箱", exact: true }).waitFor();
  await page.reload();
  await page.getByText(address, { exact: true }).waitFor();
});

// #107: the Directory reloads asynchronously on Back.
test("Back to the Directory returns to the same colleague on a long roster", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  await page.setViewportSize({ width: 960, height: 540 });
  const lead = await bootstrap(env, messages);
  for (let i = 1; i <= 10; i++) {
    await colleague(setup, lead, `staff${i}@example.org`, `展陈第 ${i} 组`);
  }
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/members`);
  const entry = page.getByText(/^展陈第 \d+ 组$/).last();
  await entry.scrollIntoViewIfNeeded();
  const name = await entry.innerText();
  const rail = page.getByRole("navigation", { name: "常用空间" });
  await rail.getByRole("link", { name: "广场" }).click();
  await page.getByRole("heading", { name: "广场" }).waitFor();
  await page.goBack();
  const restored = page.getByText(name, { exact: true });
  await restored.waitFor();
  const box = await restored.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 540);
});

// #107: an empty query result is recoverable even with only one eligible colleague.
test("a Member can recover an empty search in the Space picker", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  await colleague(setup, lead);
  const { id } = await createSpace(env, lead, { name: "书架", private: true });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "添加成员" }).tap();
  const dialog = page.getByRole("dialog");
  const search = dialog.getByRole("searchbox");
  await search.fill("找不到的同事");
  assert.match(await dialog.innerText(), /没有找到.*清空/);
  await search.clear();
  await dialog.getByRole("button", { name: /李澄/ }).waitFor();
});

// #107: organizers use the same two names when reviewing who issued a link.
test("an invitation record distinguishes the issuer by display and real name", async (t) => {
  const { page, env, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  await editProfile(env, lead, { profileVersion: 1, displayName: "青果", bio: "", contacts: "" });
  await invite(env, lead);
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin`);
  const issuer = page.getByText(/签发$/);
  await issuer.waitFor();
  assert.match(await issuer.innerText(), /青果.*李文/);
});

// #104: revealing the address field on a phone must also reveal its next action.
test("opening email settings on a phone keeps the next step within reach", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/me`);
  await page.getByRole("button", { name: "更换邮箱" }).tap();
  const send = page.getByRole("button", { name: "获取验证码" });
  await send.waitFor();
  const box = await send.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 812, JSON.stringify(box));
});
