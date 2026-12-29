import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { deactivate } from "../../src/members.ts";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { google, png } from "../provider.ts";
import { bootstrap, codeFor, colleague } from "../site.ts";
import { capture, open, session, visit } from "./browser.ts";

// #98 personal settings, #107 sign-out, #103 theme.
test("a Member can edit a profile, find it by pinyin and sign out without history exposure", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const first = await bootstrap(env, messages);
  await colleague(setup, first);
  await session(page, env.ORIGIN, first);
  await page.goto(env.ORIGIN);
  await page.getByRole("link", { name: /个人/ }).click();
  await page.getByLabel("显示名").fill("知行");
  await page.getByLabel("简介").fill("摄影与布展");
  await page.getByRole("button", { name: "保存资料" }).click();
  await page.getByText("已保存资料。").waitFor();
  await page.getByLabel("深色").check();
  await page.getByRole("link", { name: "成员", exact: true }).click();
  await page.getByRole("searchbox").fill("zx");
  await page.getByText("摄影与布展").waitFor();
  assert.equal(await page.getByText("李澄", { exact: true }).count(), 0);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
    "dark",
  );
  await page.getByText("组织管理员", { exact: true }).waitFor();
  await capture(page, "members-dark");
  await page.getByRole("link", { name: /个人/ }).click();
  await page.getByRole("button", { name: "退出当前登录" }).click();
  await page.getByRole("heading", { name: "邮箱验证码登录" }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "邮箱验证码登录" }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /知行|李文|摄影/);
});

// #103 dark sheet and primary text must render even on a light desktop.
test("manual dark overrides the OS for the rendered reading sheet", async (t) => {
  const { page, env } = await open(t);
  await page.goto(`${env.ORIGIN}/me`);
  await page.getByLabel("深色").check();
  await page.getByRole("link", { name: "成员", exact: true }).click();
  await page.getByRole("heading", { name: "成员通讯录" }).waitFor();
  const colors = await page.getByRole("main").evaluate((el) => {
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.color];
  });
  assert.deepEqual(colors, ["rgb(19, 22, 28)", "rgb(236, 239, 245)"]);
});

// #98 exact verbs, #100 constant orphan warning, #104 safe dialog focus.
test("administration identifies the Member and explains deactivation before committing", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const first = await bootstrap(env, messages);
  await colleague(setup, first);
  await session(page, env.ORIGIN, first);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByRole("link", { name: "成员管理" }).click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("管理李澄").click();
  await button("更正真实姓名").click();
  await page.getByLabel("真实姓名", { exact: true }).fill("李诚");
  await button("保存姓名").click();
  await button("管理李诚").waitFor();
  await button("停用成员").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/私密空间.*永久/).waitFor();
  assert.ok(
    await dialog
      .getByRole("button", { name: "取消" })
      .evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press("Escape");
  assert.ok(await button("停用成员").evaluate((el) => el === document.activeElement));
  await button("停用成员").click();
  await button("确认停用").click();
  await button("重新启用成员").click();
  await dialog.getByText(/原邮箱/).waitFor();
  await page.getByLabel("更换已丢失的邮箱").check();
  assert.ok(await button("发送重新启用码").isDisabled());
  await capture(page, "recovery-confirm");
});

// #100. Two labeled verification fields, distinct from recovery.
test("personal settings distinguish both inboxes and explain lost email", async (t) => {
  const { env, messages, page } = await open(t, true);
  await page.goto(`${env.ORIGIN}/me`);
  await page.getByRole("button", { name: "更换邮箱", exact: true }).tap();
  await page.getByText(/联系组织管理员.*原邮箱|原邮箱.*联系组织管理员/).waitFor();
  await page.getByLabel("新邮箱", { exact: true }).fill("updated@example.org");
  await page.getByRole("button", { name: "获取验证码" }).tap();
  const old = page.getByLabel("原邮箱验证码");
  await old.waitFor();
  await old.fill(codeFor(messages, env.OWNER));
  await page.getByLabel("新邮箱验证码").fill(codeFor(messages, "updated@example.org"));
  await page.getByRole("button", { name: "确认更换" }).tap();
  await page.getByText("updated@example.org", { exact: true }).waitFor();
});

// #107. Personal includes the limits of operator access and original storage.
test("personal explains access and backup and links My Posts to their Space", async (t) => {
  const { page, env, me: member } = await open(t);
  await publish(env, member, { ...opening("一楼集合"), title: "出发时间" });
  await page.goto(`${env.ORIGIN}/me`);
  await page.getByText("访问与备份", { exact: true }).click();
  const text = await page.locator("main").innerText();
  assert.match(text, /端到端加密/);
  assert.match(text, /运维人员/);
  assert.match(text, /Google Drive/);
  assert.match(text, /原件/);
  await page.getByRole("link", { name: "我的帖子" }).click();
  await page.getByRole("link", { name: /出发时间/ }).click();
  await page.getByText("一楼集合", { exact: true }).waitFor();
});

// #98. Bylines resolve the current avatar. Opening one shows a profile, not login email.
test("a profile photo reaches an earlier byline and the Member card", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const owner = await bootstrap(env, messages);
  const peer = await colleague(setup, owner);
  const head = await publish(env, owner, opening("现在集合"));
  google(t);
  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/me`);
  await page
    .getByLabel("上传头像")
    .setInputFiles({ name: "样片.png", mimeType: "image/png", buffer: Buffer.from(png) });
  await page.getByRole("img", { name: "李文的头像" }).waitFor();
  await page.getByLabel("简介").fill("展陈设计");
  await page.getByRole("button", { name: "保存资料" }).click();
  await page.getByText("已保存资料。").waitFor();
  await session(page, env.ORIGIN, peer);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const photo = page.getByRole("article").getByRole("img", { name: "李文的头像" });
  await photo.waitFor();
  await photo.evaluate((el) => (el as HTMLImageElement).decode());
  const byline = page.getByRole("article").getByRole("button", { name: "李文", exact: true });
  assert.equal(await byline.count(), 1);
  await photo.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("展陈设计").waitFor();
  assert.doesNotMatch(await dialog.innerText(), /@example/);
});

// #103 and #107: a five-character name fits the 375 px header without clipping its last glyph.
test("the 375 px header shows a short display name without cutting off a character", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const issuer = await bootstrap(env, messages);
  const name = "小林在布展";
  const member = await colleague(setup, issuer, "lin@example.org", name);
  await publish(env, issuer, opening("未读帖子"));
  await session(page, env.ORIGIN, member);
  await page.goto(env.ORIGIN);
  const personal = page.getByRole("link", { name: `个人，${name}` });
  await page.getByRole("link", { name: /动态，1 条未读/ }).waitFor();
  const fit = await personal.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    const edge = el.getBoundingClientRect();
    return text.right <= edge.right && text.left >= edge.left && edge.right <= innerWidth;
  });
  await capture(page, "mobile-identity");
  assert.ok(fit);
});

// #107: one persistent header, including secondary destinations.
test("top navigation identifies the current destination as the Member moves", async (t) => {
  const { page, env } = await open(t);
  await page.goto(`${env.ORIGIN}/activity`);
  const bar = page.getByRole("banner");
  const feed = bar.getByRole("link", { name: /动态/ });
  const members = bar.getByRole("link", { name: "成员", exact: true });
  assert.equal(await feed.getAttribute("aria-current"), "page");
  await members.click();
  await members.and(page.locator('[aria-current="page"]')).waitFor();
  assert.equal(await feed.getAttribute("aria-current"), null);
  await page.getByRole("link", { name: "组织管理", exact: true }).click();
  await members.and(page.locator('[aria-current="location"]')).waitFor();
  const personal = bar.getByRole("link", { name: /个人，/ });
  await personal.click();
  await page.getByRole("link", { name: "我的帖子" }).click();
  await personal.and(page.locator('[aria-current="location"]')).waitFor();
  assert.equal(await members.getAttribute("aria-current"), null);
});

// #107: a secondary destination is a full mobile page with its own reading position.
test("Back to my Posts restores the selected title in place", async (t) => {
  const { env, page, me: author } = await open(t, true);
  for (let day = 10; day < 26; day++) await publish(env, author, opening(`记录第 ${day} 天`));
  await page.setViewportSize({ width: 375, height: 520 });
  await page.goto(`${env.ORIGIN}/me/posts`);
  const target = page.getByRole("link", { name: /记录第 17 天/ });
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const top = () => target.evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await target.tap();
  await page.getByRole("article").getByText("记录第 17 天").waitFor();
  await page.goBack();
  assert.ok(Math.abs((await top()) - before) < 2);
});

// ADR 0016 & #107: deactivated authors remain historically attributed across list, activity,
// reply context, reply preview, and invitation history without leaking emails.
test("deactivated authors remain attributed across Space list, Activity, replies, and invitation history", async (t) => {
  const setup = await visit(t, true);
  const { env, messages, page } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const author = await colleague(setup, orgAdmin);
  const { post } = await publish(env, author, opening("录音时间表"));
  const second = await publish(env, author, { ...opening("周六加一场"), post });
  await deactivate(env, orgAdmin, { id: (await home(env, author)).me.id });
  await session(page, env.ORIGIN, orgAdmin);

  await page.goto(env.ORIGIN);
  assert.match(await page.getByRole("link", { name: /录音时间表/ }).innerText(), /李澄.*已停用/);

  await page.goto(`${env.ORIGIN}/activity`);
  for (const title of ["录音时间表", "周六加一场"]) {
    assert.match(
      await page.getByRole("link", { name: new RegExp(title) }).innerText(),
      /李澄.*已停用/,
    );
  }
  assert.doesNotMatch(await page.getByRole("main").innerText(), /@example.org/);

  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const source = page.getByRole("article").filter({ hasText: "周六加一场" });
  await source.getByRole("button", { name: "回复", exact: true }).tap();
  await page.getByRole("textbox", { name: "正文", exact: true }).waitFor();
  assert.equal(await page.getByText(/回复 李澄.*已停用.*#2/).count(), 1);

  await publish(env, orgAdmin, { ...opening("收到"), post, replyTo: second.entry });
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await page.getByRole("button", { name: "查看回复对象 #2" }).tap();
  await page.getByRole("button", { name: "跳到 #2" }).waitFor();
  assert.ok(await page.getByText("李澄（已停用） · #2", { exact: true }).isVisible());

  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByText(/已失效的邀请/).tap();
  assert.match(await page.getByText(/已加入.*李澄/).innerText(), /李澄.*已停用/);
});
