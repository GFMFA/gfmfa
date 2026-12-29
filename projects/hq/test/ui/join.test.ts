import assert from "node:assert/strict";
import { test } from "node:test";
import { join, requestCode, verifyCode } from "../../src/admission.ts";
import { invite } from "../../src/invitations.ts";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { app } from "../provider.ts";
import { bootstrap, codeFor } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

// #103 neutral invitation foyer, #104 touch targets, #107 sign-in destination.
test("an invited Member joins on a phone and arrives in Commons", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const orgAdmin = await bootstrap(env, messages);
  const { link } = await invite(env, orgAdmin);
  await page.goto(link);
  await page.getByRole("heading", { name: "受邀加入 HQ" }).waitFor();
  assert.ok(await page.getByText("H", { exact: true }).isVisible());
  assert.doesNotMatch(await page.getByRole("main").innerText(), /样例/);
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
  await page.getByRole("heading", { name: "加入 样例 HQ" }).waitFor();
  assert.equal(await page.getByText("H", { exact: true }).count(), 0);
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
  assert.equal(await page.getByText("H", { exact: true }).count(), 0);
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
  const orgAdmin = await bootstrap(env, messages);
  await session(page, env.ORIGIN, orgAdmin);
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
  // In-app navigation reuses already-loaded modules without re-downloading them.
  const afterNav = await metrics();
  assert.equal(afterNav.filter((row) => first.some((s) => s.url === row.url)).length, first.length);
  // A hard reload still reuses cached content-addressed scripts with zero transferred bytes.
  await page.reload();
  await page.getByRole("link", { name: /另一个窗口新增/ }).waitFor();
  const reused = (await metrics()).filter((row) => first.some((s) => s.url === row.url));
  assert.ok(reused.length > 0);
  assert.equal(
    reused.reduce((n, row) => n + row.bytes, 0),
    0,
  );
});

// #107 and https://playwright.dev/docs/api/class-route#route-abort
test("retrying a missing invitation response leaves just one usable link", async (t) => {
  const { env, messages, page } = await visit(t);
  const issuer = await bootstrap(env, messages);
  await session(page, env.ORIGIN, issuer);
  await page.goto(env.ORIGIN);
  await page.getByRole("link", { name: "成员", exact: true }).click();
  await page.getByRole("link", { name: "组织管理" }).click();
  await page.getByLabel(/指定邮箱/).fill("visitor@example.org");
  await page.route(
    "**/api/invite",
    async (route) => {
      const response = await app(env, issuer).post("invite", route.request().postDataJSON());
      assert.ok(response.ok);
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  const issue = page.getByRole("button", { name: "生成邀请链接" });
  await issue.click();
  await page.getByText(/网络连接中断/).waitFor();
  await issue.click();
  const link = await page.getByLabel("邀请链接", { exact: true }).inputValue();
  await page.reload();
  await page.getByText("visitor@example.org", { exact: true }).first().waitFor();
  const view = page.getByRole("button", { name: "查看链接" });
  assert.equal(await view.count(), 1);
  await view.click();
  assert.equal(await page.getByLabel("邀请链接", { exact: true }).inputValue(), link);
});

// #107: reaching the time limit later must not change why a spent invitation stopped working.
test("a spent invitation still explains exhaustion after its time limit", async (t) => {
  const { env, messages, page } = await visit(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const issuer = await bootstrap(env, messages);
  const { id: invitation, link } = await invite(env, issuer, { hours: 1 });
  const email = "visitor@example.org";
  await requestCode(env, { email, invitation });
  const { proof } = await verifyCode(env, { email, invitation, code: codeFor(messages, email) });
  assert.ok(proof);
  await join(env, { proof, realName: "李澄" });
  t.mock.timers.tick(3600000);
  await page.goto(link);
  await page.getByText(/邀请已过期|邀请名额已用完/).waitFor();
  assert.match(await page.locator("main").innerText(), /邀请名额已用完/);
});
