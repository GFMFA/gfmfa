import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { folder } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, membership } from "../../src/spaces.ts";
import { opening, referenceBlock } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { open, session, visit } from "./browser.ts";

test("Post to Drive preserves in-app return across layout switch and subfolder navigation", async (t) => {
  const { page, env, me: owner } = await open(t);
  const dir = await folder(env, owner, { space: "commons", name: "渡口与早市" });
  await folder(env, owner, { space: "commons", parent: dir.id, name: "早班船" });
  const head = await publish(env, owner, {
    ...opening("先看这组素材"),
    title: "挑照片",
    blocks: [referenceBlock(dir.id, "folder")],
  });
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("link", { name: "在网盘中打开渡口与早市" }).click();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("渡口与早市").waitFor();
  await page.getByRole("button", { name: "返回原帖" }).waitFor();
  await page.getByRole("button", { name: "网格" }).click();
  await page.getByRole("button", { name: "返回原帖" }).waitFor();
  await page.getByRole("link", { name: "早班船" }).click();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("早班船").waitFor();
  await page.getByRole("button", { name: "返回原帖" }).click();
  await page.getByRole("heading", { name: "挑照片" }).waitFor();
});

test("browser Back closes a folder-bound Drive dialog instead of submitting to the wrong parent", async (t) => {
  const { page, env, me: owner } = await open(t);
  await folder(env, owner, { space: "commons", name: "渡口与早市" });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("link", { name: "渡口与早市" }).click();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("渡口与早市").waitFor();
  await page.getByRole("button", { name: "新建文件夹" }).click();
  const dialog = page.getByRole("dialog", { name: "新建文件夹" });
  await dialog.waitFor();
  await page.goBack();
  await page.getByRole("link", { name: "渡口与早市" }).waitFor();
  assert.equal(await dialog.count(), 0);
});

test("revoking private Space access clears private names and drafts on immediate in-app navigation", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const peer = await colleague({ env, messages }, owner);
  const peerMe = (await home(env, peer)).me.id;
  const secret = await createSpace(env, owner, { name: "私密稿件", private: true });
  await membership(env, owner, { id: secret.id, member: peerMe, add: true });

  await session(page, env.ORIGIN, peer);
  const room = `${env.ORIGIN}/s/${secret.id}`;
  const compose = page.getByRole("button", { name: "发新帖" });
  const title = page.getByRole("textbox", { name: /^标题/ });
  const cancel = page.getByRole("button", { name: "取消" });
  await page.goto(room);
  await compose.click();
  await title.fill("未发出的机密草稿");
  await cancel.click();
  await compose.click();
  assert.equal(await title.inputValue(), "未发出的机密草稿");
  await cancel.click();

  await membership(env, owner, { id: secret.id, member: peerMe, add: false });
  await page
    .getByRole("navigation", { name: "常用空间" })
    .getByRole("link", { name: "广场" })
    .click();
  await page.getByRole("heading", { name: "广场", exact: true }).waitFor();
  await page.locator("body").filter({ hasText: "私密稿件" }).waitFor({ state: "hidden" });

  // A new grant can hide old data even if another local user could still read the draft.
  const { origins } = await page.context().storageState({ indexedDB: true });
  assert.doesNotMatch(JSON.stringify(origins), /未发出的机密草稿/);

  // ADR 0019. Restoring access must not bring back private writing from the old session.
  await membership(env, owner, { id: secret.id, member: peerMe, add: true });
  await page.goto(room);
  await compose.click();
  assert.equal(await title.inputValue(), "");
});
