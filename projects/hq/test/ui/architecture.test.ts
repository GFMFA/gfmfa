import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { folder } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, membership } from "../../src/spaces.ts";
import { opening, referenceBlock } from "../post-data.ts";
import { google, png, sendUpload } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { open, session, visit } from "./browser.ts";

for (const fallback of [false, true]) {
  const mode = fallback ? "without typed CSS attributes" : "with motion";
  test(`Post list highlights follow the pointer and keyboard ${mode}`, async (t) => {
    const { page, env, me } = await open(t);
    await publish(env, me, { ...opening("晨间"), title: "头班船" });
    await publish(env, me, { ...opening("傍晚"), title: "末班船" });
    if (fallback) {
      await page.addInitScript(() => {
        CSS.supports = () => false;
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
    }
    await page.goto(env.ORIGIN);
    const rows = page.locator(".post-link");
    const highlighted = (index: number) =>
      rows.nth(index).evaluate(async (row) => {
        const list = row.parentElement;
        if (!list) throw new Error("Post list missing");
        await Promise.allSettled(list.getAnimations({ subtree: true }).map((a) => a.finished));
        const style = getComputedStyle(list, "::before");
        const rect = row.getBoundingClientRect();
        const base = list.getBoundingClientRect();
        return (
          style.opacity === "1" &&
          Math.abs(Number.parseFloat(style.top) - (rect.top - base.top + 3)) < 1 &&
          Math.abs(Number.parseFloat(style.left) - (rect.left - base.left - 8)) < 1 &&
          Math.abs(Number.parseFloat(style.width) - (rect.width + 16)) < 1 &&
          Math.abs(Number.parseFloat(style.height) - (rect.height - 6)) < 1
        );
      });
    await rows.first().locator("strong").hover();
    assert.ok(await highlighted(0));
    await rows.last().locator("strong").hover();
    assert.ok(await highlighted(1));
    // Modern CSS engines must not mask a broken fallback during this test.
    if (fallback)
      assert.equal(await page.locator(".post-list").getAttribute("data-glide-top"), null);
    else
      assert.equal(
        await rows.first().evaluate((row) => getComputedStyle(row).getPropertyValue("--glide-top")),
        "",
      );
    await page.mouse.move(1, 1);
    assert.equal(await highlighted(1), false);
    await rows.last().focus();
    await page.keyboard.press("Shift+Tab");
    assert.ok(await highlighted(0));
    await page.keyboard.press("Tab");
    assert.ok(await highlighted(1));
  });
}

test("nested menu highlights stay inside the open formatting popover", async (t) => {
  const { page, env } = await open(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "发新帖" }).click();
  const opacity = (selector: string) =>
    page.locator(selector).evaluate((element) => getComputedStyle(element, "::before").opacity);
  const more = page.getByRole("button", { name: "更多格式" });
  await more.locator("svg").hover();
  assert.equal(await opacity(".format-tools"), "1");
  await more.click();
  await page.getByRole("button", { name: "代码段", exact: true }).hover();
  assert.equal(await opacity(".format-tools .popover:popover-open"), "1");
  assert.equal(await opacity(".format-tools"), "0");
});

test("Post list displays the author's avatar consistent with directory and reading views", async (t) => {
  const { page, env, me: owner } = await open(t);
  google(t);
  await sendUpload(env, owner, "头像.png", png, { kind: "avatar" });
  await publish(env, owner, { ...opening("江岸试音"), title: "头班船记录" });
  await page.goto(env.ORIGIN);
  const row = page.getByRole("link", { name: /头班船记录/ });
  await row.waitFor();
  const avatar = row.locator("img").first();
  await avatar.waitFor();
  const naturalWidth = await avatar.evaluate(async (el: HTMLImageElement) => {
    await el.decode();
    return el.naturalWidth;
  });
  assert.ok(naturalWidth > 0 && (await avatar.isVisible()));
});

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
  await page.goto(`${env.ORIGIN}/s/${secret.id}`);
  await page.getByRole("button", { name: "发新帖" }).click();
  await page.getByRole("textbox", { name: /^标题/ }).fill("未发出的机密草稿");
  await page.getByRole("button", { name: "取消" }).click();
  const hadDraft = await page.evaluate(() =>
    Object.keys(localStorage).some((k) => k.startsWith("draft:")),
  );
  assert.equal(hadDraft, true);

  await membership(env, owner, { id: secret.id, member: peerMe, add: false });
  await page
    .getByRole("navigation", { name: "常用空间" })
    .getByRole("link", { name: "广场" })
    .click();
  await page.waitForFunction(
    () =>
      !(document.body.textContent ?? "").includes("私密稿件") &&
      !Object.keys(localStorage).some((k) => k.startsWith("draft:")),
    undefined,
    { timeout: 5000 },
  );
});

test("in-app links to the same Post stay synchronized after Post view switches", async (t) => {
  const { page, env, me: owner } = await open(t);
  const head = await publish(env, owner, { ...opening("第一段内容"), title: "视图同步测试" });
  const postUrl = `${env.ORIGIN}/?post=${head.post}`;
  await page.goto(postUrl);
  await page.getByRole("button", { name: "画廊" }).click();
  await page.waitForURL((url) => url.searchParams.get("view") === "gallery");
  await page.evaluate((href) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = "回到同一帖子";
    document.querySelector("main")?.appendChild(a);
  }, postUrl);
  await page.getByRole("link", { name: "回到同一帖子" }).click();
  await page.getByRole("button", { name: "讨论", pressed: true }).waitFor();
});
