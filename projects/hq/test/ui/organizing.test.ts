import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Page } from "playwright";
import { home } from "../../src/admission.ts";
import { folder } from "../../src/drive.ts";
import { createSpace, manager } from "../../src/spaces.ts";
import { google, png, stored } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

async function collaborators(t: TestContext, phone = false) {
  const setup = await visit(t, phone);
  const { browser, env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const peer = await browser.newPage({ ignoreHTTPSErrors: true });
  peer.setDefaultTimeout(7000);
  await session(peer, env.ORIGIN, await colleague(setup, owner));
  await session(page, env.ORIGIN, owner);
  await page.clock.install();
  return { env, owner, page, peer, drive: `${env.ORIGIN}/?tab=drive` };
}

async function openAction(page: Page, url: string, name: string, action: string) {
  await page.goto(url);
  await page.getByRole("button", { name: `${name}的操作`, exact: true }).click();
  await page.getByRole("button", { name: action, exact: true }).click();
  return page.getByRole("dialog");
}

async function chooseDestination(page: Page, url: string, name: string) {
  const dialog = await openAction(page, url, "展墙.png", "移动");
  await dialog.getByRole("button", { name, exact: true }).click();
}

// #107. Foreground refresh must not authorize a stale edit over another Member's rename.
test("an open rename cannot replace another Member's newer Folder name", async (t) => {
  const { env, owner, page, peer, drive } = await collaborators(t);
  await folder(env, owner, { space: "commons", name: "展墙" });
  const dialog = await openAction(page, drive, "展墙", "重命名");
  const draft = dialog.getByLabel("新名称");
  await draft.fill("展墙初稿");
  await openAction(peer, drive, "展墙", "重命名");
  await peer.getByLabel("新名称").fill("展墙定稿");
  await peer.getByRole("button", { name: "保存" }).click();
  const current = peer.getByRole("link", { name: "展墙定稿" });
  await current.waitFor();
  await page.clock.fastForward(30000);
  await page.getByText("展墙定稿", { exact: true }).waitFor();
  await draft.press("Enter");
  const conflict = dialog.getByRole("alert");
  await conflict.or(page.getByText("展墙初稿", { exact: true })).waitFor();
  await capture(page, "drive-rename-conflict");
  await peer.reload();
  await peer.getByRole("button", { name: "新建文件夹" }).waitFor();
  assert.ok(await current.isVisible(), "The other Member's saved name must survive");
  assert.equal(await draft.inputValue(), "展墙初稿");
  assert.match(await conflict.innerText(), /名称.*已.*展墙定稿.*取消/);
  assert.ok(await dialog.getByRole("button", { name: "保存" }).isDisabled());
  await page.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "展墙定稿的操作" }).click();
  await page.getByRole("button", { name: "重命名" }).click();
  assert.equal(await draft.inputValue(), "展墙定稿");
});

// #107, story 37 and ADR 0013. A link follows the File, but a pending move still
// belongs to the earlier location. The provider fixture supplies only the original upload.
test("an open move from a File link cannot undo another Member's move", async (t) => {
  const { env, owner, page, peer, drive } = await collaborators(t, true);
  await folder(env, owner, { space: "commons", name: "初选" });
  await folder(env, owner, { space: "commons", name: "定稿" });
  google(t);
  const { file } = await stored(env, owner, "展墙.png", png);
  const url = `${drive}&item=${file}`;
  await chooseDestination(page, url, "初选");
  await chooseDestination(peer, url, "定稿");
  await peer.getByRole("button", { name: "移到这里" }).click();
  const current = peer.getByRole("navigation", { name: "当前位置" });
  await current.getByRole("link", { name: "定稿" }).waitFor();
  await page.clock.fastForward(30000);
  await page.getByLabel("当前位置").getByText("定稿", { exact: true }).waitFor();
  const move = page.getByRole("button", { name: "移到这里" });
  if (await move.isEnabled()) await move.tap();
  const conflict = page.getByRole("dialog").getByRole("alert");
  await conflict.or(page.getByRole("link", { name: "初选" })).waitFor();
  await capture(page, "drive-move-conflict");
  await peer.reload();
  await peer.getByRole("button", { name: "预览展墙.png" }).waitFor();
  assert.match(await current.innerText(), /定稿/);
  assert.match(await conflict.innerText(), /位置.*已.*取消/);
  assert.ok(await move.isDisabled());
});

// #107. A Trash confirmation and its reason concern the target the Member opened.
test("a pending Trash confirmation cannot remove a renamed Folder", async (t) => {
  const { env, owner, page, peer, drive } = await collaborators(t);
  await folder(env, owner, { space: "commons", name: "待退回" });
  const dialog = await openAction(page, drive, "待退回", "移入回收站");
  await dialog.getByLabel(/原因/).fill("等待补交材料");
  await openAction(peer, drive, "待退回", "重命名");
  await peer.getByLabel("新名称").fill("已验收");
  await peer.getByRole("button", { name: "保存" }).click();
  const current = peer.getByRole("link", { name: "已验收" });
  await current.waitFor();
  await page.clock.fastForward(30000);
  await page.getByText("已验收", { exact: true }).first().waitFor();
  const remove = dialog.getByRole("button", { name: "确认移入" });
  if (await remove.isEnabled()) await remove.click();
  const conflict = dialog.getByRole("alert");
  await conflict.or(page.getByText(/这里还没有文件/)).waitFor();
  await capture(page, "drive-trash-conflict");
  await peer.reload();
  await peer.getByRole("button", { name: "新建文件夹" }).waitFor();
  assert.ok(await current.isVisible(), "The renamed Folder must remain in Drive");
  assert.ok(await dialog.getByText("待退回", { exact: true }).isVisible());
  assert.equal(await dialog.getByLabel(/原因/).inputValue(), "等待补交材料");
  assert.match(await conflict.innerText(), /名称.*已.*已验收.*取消/);
  assert.ok(await remove.isDisabled());
  await dialog.getByRole("button", { name: "取消" }).click();
  await page.getByRole("link", { name: "已验收" }).waitFor();
});

// #107. Permanent deletion needs fresh confirmation even when a move leaves the name intact.
test("a pending permanent deletion cannot erase a relocated File", async (t) => {
  const { env, owner, page, peer, drive } = await collaborators(t, true);
  await folder(env, owner, { space: "commons", name: "已验收" });
  google(t);
  const { file } = await stored(env, owner, "展墙.png", png);
  const url = `${drive}&item=${file}`;
  const dialog = await openAction(page, url, "展墙.png", "立即永久删除");
  await dialog.getByText("展墙.png", { exact: true }).waitFor();
  await chooseDestination(peer, url, "已验收");
  await peer.getByRole("button", { name: "移到这里" }).click();
  const current = peer.getByRole("navigation", { name: "当前位置" });
  await current.getByRole("link", { name: "已验收" }).waitFor();
  await page.clock.fastForward(30000);
  await page.getByLabel("当前位置").getByText("已验收", { exact: true }).waitFor();
  const remove = dialog.getByRole("button", { name: "确认永久删除" });
  if (await remove.isEnabled()) await remove.tap();
  const conflict = dialog.getByRole("alert");
  await page.getByRole("alert").waitFor();
  await capture(page, "drive-erase-conflict");
  await peer.reload();
  const preview = peer.getByRole("button", { name: "预览展墙.png" });
  await preview.or(peer.getByRole("alert")).waitFor();
  assert.ok(await preview.isVisible(), "The relocated File must survive");
  assert.match(await current.innerText(), /已验收/);
  assert.match(await conflict.innerText(), /位置.*已.*取消/);
  assert.ok(await remove.isDisabled());
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "展墙.png的操作" }).waitFor();
});

// ADR 0013 and #107. Losing stewardship revokes removal of another Member's
// Folder without removing the right to read it.
test("losing stewardship closes a pending removal in a still readable Drive", async (t) => {
  const setup = await visit(t);
  const { browser, env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const delegate = await colleague(setup, owner);
  const peer = await browser.newPage({ ignoreHTTPSErrors: true });
  const { id } = await createSpace(env, owner, { name: "展厅" });
  await manager(env, owner, { id, member: (await home(env, delegate)).me.id, appoint: true });
  await folder(env, owner, { space: id, name: "底稿" });
  await session(peer, env.ORIGIN, owner);
  await session(page, env.ORIGIN, delegate);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/s/${id}?tab=drive`);
  const actions = page.getByRole("button", { name: "底稿的操作" });
  await actions.click();
  const remove = page.getByRole("button", { name: "移入回收站" });
  await remove.click();
  const reason = page.getByLabel(/原因/);
  await reason.fill("等待复核");
  await peer.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  const dismiss = peer.getByRole("button", { name: "取消空间负责人" });
  await dismiss.click();
  await peer.getByRole("button", { name: "确认取消" }).click();
  await dismiss.waitFor({ state: "hidden" });
  await page.clock.fastForward(30000);
  await reason.waitFor({ state: "hidden" });
  await capture(page, "drive-stewardship-ended");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.getByRole("link", { name: "底稿" }).waitFor();
  await actions.click();
  await page.getByRole("button", { name: "重命名" }).waitFor();
  assert.equal(await remove.count(), 0);
});
