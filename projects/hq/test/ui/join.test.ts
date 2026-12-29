import assert from "node:assert/strict";
import { test } from "node:test";
import { invite } from "../../src/invitations.ts";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { bootstrap, codeFor } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

// #103 neutral invitation foyer, #104 touch targets, #107 sign-in destination.
test("an invited Member joins on a phone and arrives in Commons", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const admin = await bootstrap(env, messages);
  const { link } = await invite(env, admin);
  await page.goto(link);
  await page.getByRole("heading", { name: "受邀加入 HQ" }).waitFor();
  await capture(page, "foyer-mobile");
  const email = "guest@example.org";
  const mailbox = page.getByLabel("工作或常用邮箱");
  assert.equal(await mailbox.inputValue(), "");
  await mailbox.fill(email);
  const send = page.getByRole("button", { name: "获取验证码" });
  assert.ok(((await send.boundingBox())?.height ?? 0) >= 44);
  await send.tap();
  const code = page.getByLabel("邮箱验证码", { exact: true });
  await code.waitFor();
  await code.fill(codeFor(messages, email));
  await page.getByRole("button", { name: "验证邮箱" }).tap();
  await page.getByLabel("真实姓名").fill("赵意");
  await page.getByLabel("显示名").fill("小意");
  await page.getByRole("button", { name: "完成加入" }).tap();
  await page.getByRole("heading", { name: "广场", exact: true }).waitFor();
  assert.doesNotMatch(page.url(), /join/);
  await capture(page, "commons-mobile");
});

// #107: recover next to the failed action, support keyboard-only sign-in.
test("desktop sign-in keeps focus and supports changing the address after an error", async (t) => {
  const { page, env, messages } = await visit(t);
  await bootstrap(env, messages);
  await page.goto(env.ORIGIN);
  await page.getByRole("heading", { name: "邮箱验证码登录" }).waitFor();
  await page.getByText(/联系组织管理员/).waitFor();
  await capture(page, "login-light");
  const email = page.getByLabel("工作或常用邮箱");
  await email.fill("unknown@example.org");
  await page.keyboard.press("Enter");
  const code = page.getByLabel("邮箱验证码", { exact: true });
  await code.waitFor();
  assert.ok(await code.evaluate((el) => el === document.activeElement));
  await page.keyboard.type("000000");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "更换邮箱" }).click();
  await email.fill(env.OWNER);
  await page.keyboard.press("Enter");
  await code.waitFor();
  await page.keyboard.type(codeFor(messages, env.OWNER));
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "广场", exact: true }).waitFor();
});

// #102: membership management stays separate from the directory.
test("an Org Admin can fold the rail and issue and revoke an invitation", async (t) => {
  const { env, messages, page } = await visit(t);
  const admin = await bootstrap(env, messages);
  await session(page, env.ORIGIN, admin);
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "收起" }).click();
  await page.getByRole("link", { name: "成员", exact: true }).click();
  await page.getByRole("button", { name: "展开" }).click();
  await page.getByRole("link", { name: "组织管理" }).click();
  await page.getByRole("button", { name: "生成邀请链接" }).click();
  const link = await page.getByLabel("邀请链接", { exact: true }).inputValue();
  await capture(page, "invitations");
  await page.getByRole("button", { name: "撤销邀请" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "确认撤销" }).click();
  await page.getByText("已撤销", { exact: true }).waitFor();
  await page.context().clearCookies();
  await page.goto(link);
  await page.getByText(/邀请已撤销/).waitFor();
});

// #107. Reuse already delivered, content-addressed scripts on ordinary warm navigation.
// https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/transferSize
test("ordinary repeat visits reuse unchanged JavaScript while rendering fresh content", async (t) => {
  const { env, messages, page } = await visit(t);
  const member = await bootstrap(env, messages);
  await session(page, env.ORIGIN, member);
  await page.goto(env.ORIGIN);
  await page.getByText(/还没有帖子/).waitFor();
  const metrics = () =>
    page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter(
          (r) =>
            new URL(r.name).origin === location.origin &&
            new URL(r.name).pathname.endsWith(".js") &&
            (r as PerformanceResourceTiming).decodedBodySize > 0,
        )
        .map((r) => ({ url: r.name, bytes: (r as PerformanceResourceTiming).transferSize })),
    );
  const first = await metrics();
  assert.ok(first.some((asset) => asset.bytes > 0));
  await page.getByRole("link", { name: "全部空间" }).click();
  await page.getByRole("heading", { name: "全部空间" }).waitFor();
  await publish(env, member, opening("另一个窗口新增"));
  await page
    .getByRole("navigation", { name: "常用空间" })
    .getByRole("link", { name: "广场" })
    .click();
  await page.getByRole("link", { name: /另一个窗口新增/ }).waitFor();
  const reused = (await metrics()).filter((row) => first.some((s) => s.url === row.url));
  assert.ok(reused.length > 0);
  assert.equal(
    reused.reduce((n, row) => n + row.bytes, 0),
    0,
  );
});
