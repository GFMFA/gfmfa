import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { home } from "../../src/admission.ts";
import { deactivate } from "../../src/members.ts";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { session, visit } from "./browser.ts";

async function formerAuthor(t: TestContext) {
  const setup = await visit(t, true);
  const { env, messages, page } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const author = await colleague(setup, orgAdmin);
  const { post } = await publish(env, author, opening("录音时间表"));
  const second = await publish(env, author, { ...opening("周六加一场"), post });
  await deactivate(env, orgAdmin, { id: (await home(env, author)).me.id });
  await session(page, env.ORIGIN, orgAdmin);
  return { env, page, post, orgAdmin, second };
}

// ADR 0016. Historical authorship stays visible after deactivation.
test("the Space list distinguishes a deactivated Post author", async (t) => {
  const { env, page } = await formerAuthor(t);
  await page.goto(env.ORIGIN);
  const row = page.getByRole("link", { name: /录音时间表/ });
  assert.match(await row.innerText(), /李澄.*已停用/);
});

// #107. A Member can encounter the same author on the opening and a reply in Activity.
test("both activity links identify a deactivated author", async (t) => {
  const { env, page } = await formerAuthor(t);
  await page.goto(`${env.ORIGIN}/activity`);
  for (const title of ["录音时间表", "周六加一场"]) {
    const row = page.getByRole("link", { name: new RegExp(title) });
    assert.match(await row.innerText(), /李澄.*已停用/);
  }
  assert.doesNotMatch(await page.getByRole("main").innerText(), /@example.org/);
});

// #107. The reader can scroll away from an inactive target while drafting a reply.
test("writing to a former author preserves the status in the reply context", async (t) => {
  const { env, page, post } = await formerAuthor(t);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const source = page.getByRole("article").filter({ hasText: "周六加一场" });
  await source.getByRole("button", { name: "回复", exact: true }).tap();
  await page.getByRole("textbox", { name: "正文", exact: true }).waitFor();
  assert.equal(await page.getByText(/回复 李澄.*已停用.*#2/).count(), 1);
});

test("the reply preview identifies its former author next to the original number", async (t) => {
  const { env, page, post, orgAdmin, second } = await formerAuthor(t);
  await publish(env, orgAdmin, { ...opening("收到"), post, replyTo: second.entry });
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await page.getByRole("button", { name: "查看回复对象 #2" }).tap();
  await page.getByRole("button", { name: "跳到 #2" }).waitFor();
  assert.ok(await page.getByText("李澄（已停用） · #2", { exact: true }).isVisible());
});

// #107. A past redemption is historical, even when the recipient is no longer active.
test("invitation history marks a deactivated recipient", async (t) => {
  const { env, page } = await formerAuthor(t);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByText(/已失效的邀请/).tap();
  const record = page.getByText(/已加入.*李澄/);
  assert.match(await record.innerText(), /李澄.*已停用/);
});
