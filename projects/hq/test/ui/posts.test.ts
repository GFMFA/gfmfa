import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { editProfile } from "../../src/directory.ts";
import { lock, pin, publish, revise } from "../../src/posts.ts";
import { erase } from "../../src/trash.ts";
import { opening, prose } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, open, session, visit } from "./browser.ts";

// #103 and #104: new Post in a dialog, reply in flow with a focused editor.
test("a Member creates a Post then writes an inline reply and returns to the list", async (t) => {
  const { page, env } = await open(t);
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("发新帖").click();
  const dialog = page.getByRole("dialog", { name: "发新帖" });
  const title = "展签排版确认";
  await dialog.getByRole("textbox", { name: /^标题/ }).fill(title);
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.fill("展签放在作品右侧，正文请对齐第一行。");
  await capture(page, "compose-light");
  await button("发布帖子").click();
  await page.getByRole("heading", { name: title }).waitFor();
  await button("写回复").click();
  await editor.waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.ok(await editor.evaluate((el) => el === document.activeElement));
  await page.keyboard.insertText("建议留出两行的位置。");
  await button("发送回复").click();
  await page.getByText("#2", { exact: true }).waitFor();
  await page.reload();
  await page.getByText("建议留出两行的位置。", { exact: true }).waitFor();
  await capture(page, "reading-light");
  const exits = await page
    .getByRole("main")
    .getByRole("link")
    .evaluateAll(
      (links) =>
        links.filter(
          (link) => link instanceof HTMLAnchorElement && link.href === `${location.origin}/`,
        ).length,
    );
  assert.equal(exits, 1);
  await page.getByRole("link", { name: "帖子", exact: true }).click();
  await page.getByRole("link", { name: new RegExp(title) }).waitFor();
  await page.getByText(/1 条回复/).waitFor();
});

// #96 and https://github.github.com/gfm/#tables-extension-.
// Exercise the editor with real key and clipboard events.
test("rich editing preserves Markdown shortcuts and a pasted GFM table", async (t) => {
  const { env, page } = await open(t);
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("发新帖").click();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.click();
  await page.keyboard.type("## ");
  await page.keyboard.insertText("布展清单");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+b");
  await page.keyboard.insertText("请检查");
  await page.keyboard.press("Control+b");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- [ ] ");
  await page.keyboard.insertText("打印标签");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.evaluate(() =>
    navigator.clipboard.writeText("| 项目 | 份数 |\n| --- | --- |\n| 立牌 | 20 |"),
  );
  await page.keyboard.press("Control+v");
  await editor.getByText("立牌", { exact: true }).waitFor();
  await button("发布帖子").click();
  await page.getByRole("heading", { name: "布展清单" }).waitFor();
  await page
    .locator("strong")
    .getByText("请检查", { exact: true })
    .or(page.locator("strong").filter({ hasText: "请检查" }))
    .first()
    .waitFor();
  await page.getByRole("checkbox", { name: "打印标签" }).waitFor();
  await page.getByRole("cell", { name: "立牌" }).waitFor();
  await capture(page, "rich-text");
});

// #107 drafts are private to the Member and destination.
test("inline reply drafts survive reload and stay with their Post and Member", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const first = await bootstrap(env, messages);
  const second = await colleague(setup, first);
  const a = await publish(env, first, opening("纸样"));
  const b = await publish(env, first, opening("用色"));
  await session(page, env.ORIGIN, first);
  const reply = page.getByRole("button", { name: "写回复", exact: true });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  const fresh = async (post: string) => {
    await page.goto(`${env.ORIGIN}/?post=${post}`);
    await reply.click();
    await editor.waitFor();
  };
  await fresh(a.post);
  await editor.fill("这里先保留一版。");
  await page.reload();
  await reply.click();
  assert.match(await editor.innerText(), /先保留/);
  await fresh(b.post);
  assert.doesNotMatch(await editor.innerText(), /先保留/);
  await session(page, env.ORIGIN, second);
  await fresh(a.post);
  assert.doesNotMatch(await editor.innerText(), /先保留/);
});

// #98 and #104. A reply can quote several earlier Entries and mention a Member.
test("replying to one Entry keeps multiple citations and a mention inline", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const first = await bootstrap(env, messages);
  const second = await colleague(setup, first);
  const post = await publish(env, first, opening("投影方向"));
  await publish(env, second, { ...opening("向南"), post: post.post });
  await session(page, env.ORIGIN, first);
  await page.goto(`${env.ORIGIN}/?post=${post.post}`);
  await page
    .getByRole("article")
    .filter({ hasText: "向南" })
    .getByRole("button", { name: "回复", exact: true })
    .click();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.waitFor();
  await page.keyboard.type("@");
  const picker = page.getByRole("dialog", { name: "提及成员" });
  await picker.getByRole("searchbox").fill("lc");
  await picker.getByRole("button", { name: /李澄/ }).click();
  await page.keyboard.insertText(" 请看 ");
  await page.keyboard.type("#");
  await page
    .getByRole("button", { name: /引用 #1/ })
    .first()
    .click();
  await page.keyboard.insertText(" 和 ");
  await page.getByRole("button", { name: "# 帖内引用" }).click();
  await page.getByRole("button", { name: "引用 #2", exact: true }).click();
  await page.getByRole("button", { name: "网页链接" }).click();
  await page.getByLabel("网址").fill("https://example.org/art");
  await page.getByRole("button", { name: "插入链接" }).click();
  await page.getByRole("button", { name: "发送回复" }).click();
  const third = page.getByRole("article").filter({ hasText: "#3" });
  await third.getByText("@李澄", { exact: true }).waitFor();
  await third.getByText(/回复 #2/).waitFor();
  await third.getByRole("link", { name: "example.org" }).waitFor();
  const citation = third.getByRole("button", { name: "帖内引用 #1" });
  await citation.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "跳到 #1" }).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await citation.evaluate((el) => el === document.activeElement));
});

// #104 and #107. The active discussion order survives a direct jump.
test("the order menu groups surviving replies and deep links focus the target", async (t) => {
  const { env, page, me: author } = await open(t);
  const head = await publish(env, author, {
    ...opening("记录展场中的自然光。"),
    title: "现场光线",
  });
  const add = (text: string, replyTo?: string) =>
    publish(env, author, { ...opening(text), post: head.post, replyTo });
  const missing = await add("旧回复");
  await add("独立回复");
  const end = await add("南窗", missing.entry);
  await erase(env, author, { kind: "entry", id: missing.entry, confirm: true, fromTrash: false });
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const order = page.getByRole("button", { name: "视图内排列" });
  await order.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "按回复分组" }).click();
  const entries = page.getByRole("article");
  await page.getByText("#2 · 此内容不可用", { exact: true }).waitFor();
  assert.match(await entries.nth(2).innerText(), /南窗/);
  assert.match(await entries.nth(2).innerText(), /回复 此内容不可用/);
  await capture(page, "grouped-light");
  await page.goto(`${env.ORIGIN}/?post=${head.post}&order=grouped&target=${end.entry}`);
  await page.locator("article:focus").filter({ hasText: "南窗" }).waitFor();
  assert.match(await order.innerText(), /按回复分组/);
  await order.click();
  await page.keyboard.press("Escape");
  assert.ok(await order.evaluate((el) => document.activeElement === el));
});

// #96. A reaction has an identifiable author. A stale client can learn of a lock on write.
test("reaction rejection rolls back and offers an inline retry", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const head = await publish(env, orgAdmin, opening("周六见"));
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("表情回应").click();
  await button("👍").click();
  const toggle = page.getByRole("button", { name: /👍.*李澄/, disabled: false });
  await toggle.waitFor();
  await page.reload();
  await toggle.waitFor();
  await lock(env, orgAdmin, { id: head.post, locked: true });
  await toggle.click();
  await page.getByRole("alert").filter({ hasText: "锁定" }).waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await lock(env, orgAdmin, { id: head.post, locked: false });
  await button("重试").click();
  await toggle.waitFor({ state: "detached" });
  await page.getByRole("alert").waitFor({ state: "hidden" });
});

// #107. Only the author operates a checklist. History can be read side by side.
test("checking and editing create comparable versions including the opening title", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const head = await publish(env, member, {
    ...opening(""),
    title: "明日开幕",
    blocks: [
      {
        type: "prose",
        schemaVersion: 1,
        id: crypto.randomUUID(),
        data: [
          { kind: "check", checked: false, text: "挂画" },
          { kind: "paragraph", content: [{ kind: "text", text: "原计划" }] },
        ],
      },
    ],
  });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const check = page.getByRole("checkbox", { name: "挂画" });
  assert.equal(await check.isEnabled(), true);
  await check.check();
  await button("已编辑").waitFor();
  await button("主帖操作").click();
  await button("编辑").click();
  await page.getByRole("textbox", { name: /^标题/ }).fill("今日开幕");
  await button("保存修改").click();
  await page.getByRole("heading", { name: "今日开幕" }).waitFor();
  await session(page, env.ORIGIN, orgAdmin);
  await page.reload();
  assert.equal(await check.isEnabled(), false);
  assert.equal(await check.isChecked(), true);
  await button("已编辑").click();
  const history = page.getByRole("dialog", { name: "编辑记录" });
  await history.getByText("明日开幕").first().waitFor();
  await history.getByText("今日开幕").waitFor();
  await capture(page, "history-light");
});

// #98. The opening author must be able to retract without removing others' replies.
test("retraction leads through Space Trash and restores the original Post", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const head = await publish(env, member, { ...opening("修改中"), title: "样张" });
  await publish(env, orgAdmin, { ...opening("稍后再看"), post: head.post });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("主帖操作").click();
  await button("撤回主帖内容").click();
  const dialog = page.getByRole("dialog");
  assert.ok(
    await dialog
      .getByRole("button", { name: "取消" })
      .evaluate((el) => document.activeElement === el),
  );
  await button("确认撤回").click();
  await page.getByText("#1 · 此内容不可用", { exact: true }).waitFor();
  await page.getByText("稍后再看").waitFor();
  await page.getByRole("link", { name: "帖子", exact: true }).click();
  await button("管理").click();
  await page.getByRole("link", { name: "回收站" }).click();
  await page.getByText(/样张/).waitFor();
  await page.getByText(/将于.*永久删除/).waitFor();
  await button("永久删除").click();
  await dialog.getByText(/无法恢复/).waitFor();
  await page.keyboard.press("Escape");
  await button("恢复").click();
  await page.getByText("回收站为空。").waitFor();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("heading", { name: "样张" }).waitFor();
});

// #107. Stewardship applies to the Post even with an unavailable opening.
test("Post tools keep pinning available during a lock and after retraction", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const head = await publish(env, member, opening("撤回前"));
  await publish(env, orgAdmin, { ...opening("保留讨论"), post: head.post });
  await erase(env, member, { kind: "entry", id: head.entry, confirm: true, fromTrash: false });
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("帖子操作").click();
  await button("锁定帖子").click();
  await page.getByLabel(/原因/).fill("讨论已结束");
  await button("确认锁定").click();
  await page.getByText(/帖子已锁定/).waitFor();
  assert.equal(await button("写回复").count(), 0);
  await button("帖子操作").click();
  await button("置顶").click();
  await page.getByText("置顶", { exact: true }).waitFor();
  await button("帖子操作").click();
  await button("解锁帖子").click();
  await button("确认解锁").click();
  await button("写回复").waitFor();
  await button("帖子操作").click();
  await button("移入回收站").click();
  await button("确认移入").click();
  await page.getByText(/还没有帖子/).waitFor();
});

test("an open Post list follows the local day and the author's current name", async (t) => {
  const { env, page, messages } = await visit(t);
  const now = await page.evaluate(() => new Date(2026, 11, 31, 23, 59, 45).getTime());
  // Playwright records the host time at installation to replay the clock on navigation.
  await page.clock.install({ time: now - 60_000 });
  await page.clock.pauseAt(now);
  t.mock.timers.enable({ apis: ["Date"], now });
  const me = await bootstrap(env, messages);
  await session(page, env.ORIGIN, me);
  await publish(env, me, opening("集合地点"));
  await page.goto(env.ORIGIN);
  const row = page.getByRole("link", { name: /集合地点/ });
  await row.getByText("今天 23:59").waitFor();
  await page.clock.fastForward(30000);
  await row.getByText("昨天 23:59").waitFor();
  assert.match(await row.innerText(), /李文/);
  await editProfile(env, me, { profileVersion: 1, displayName: "青禾", bio: "", contacts: "" });
  await page.clock.fastForward(30000);
  await row.getByText("青禾", { exact: true }).waitFor();
  assert.match(await row.innerText(), /昨天/);
});

// #107. An old Post with a new reply precedes a newer Post only in activity order.
test("Post list order changes below a stable pinned section", async (t) => {
  const { env, page, messages } = await visit(t);
  const now = new Date(2026, 11, 30, 12).getTime();
  t.mock.timers.enable({ apis: ["Date"], now });
  await page.clock.setFixedTime(now + 2 * 86400000);
  const orgAdmin = await bootstrap(env, messages);
  const add = (text: string) => publish(env, orgAdmin, { ...opening(text), title: text });
  const fixed = await add("集合地点");
  const earlier = await add("首轮选片");
  t.mock.timers.tick(86400000);
  await add("最终校样");
  t.mock.timers.tick(86400000);
  await publish(env, orgAdmin, { ...opening("补充两张"), post: earlier.post });
  await pin(env, orgAdmin, { id: fixed.post, pinned: true });
  await session(page, env.ORIGIN, orgAdmin);
  await page.goto(env.ORIGIN);
  const rows = page
    .getByRole("main")
    .getByRole("link")
    .filter({ hasText: /集合地点|首轮选片|最终校样/ });
  await rows.first().waitFor();
  const order = async () =>
    (await rows.allInnerTexts()).map((text) => text.match(/集合地点|首轮选片|最终校样/)?.[0]);
  assert.deepEqual(await order(), ["集合地点", "首轮选片", "最终校样"]);
  assert.match(await rows.nth(1).innerText(), /最后回复.*今天/);
  await page.getByRole("button", { name: "帖子排列" }).click();
  await page.getByRole("button", { name: "最新发布" }).click();
  await rows.nth(1).filter({ hasText: "最终校样" }).waitFor();
  assert.deepEqual(await order(), ["集合地点", "最终校样", "首轮选片"]);
  assert.match(await rows.nth(1).innerText(), /昨天/);
  assert.match(await rows.nth(2).innerText(), /2026 年 12 月 30 日/);
  assert.doesNotMatch(await rows.nth(2).innerText(), /最后回复/);
  await page.reload();
  await rows.nth(1).filter({ hasText: "最终校样" }).waitFor();
  await capture(page, "ordered-posts");
});

// #104. Escape must still cancel from inside a rich-text editor.
test("Escape from the new Post editor closes the dialog, returns focus and retains the draft", async (t) => {
  const { page, env } = await open(t);
  await page.goto(env.ORIGIN);
  const trigger = page.getByRole("button", { name: "发新帖" });
  const dialog = page.getByRole("dialog", { name: "发新帖" });
  const editor = dialog.getByRole("textbox", { name: "正文", exact: true });
  await trigger.click();
  await editor.fill("下一次讨论的备忘");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.ok(await trigger.evaluate((el) => el === document.activeElement));
  await trigger.click();
  assert.equal(await editor.innerText(), "下一次讨论的备忘");
});

// #107. Only inline citations are exempt from the 44 px mobile target minimum.
test("mobile reading gives both navigation links and actions a full touch target", async (t) => {
  const { page, env, me: owner } = await open(t, true);
  const article = await publish(env, owner, opening("我们周末见。"));
  await page.goto(`${env.ORIGIN}/?post=${article.post}`);
  await page.getByText("我们周末见。").waitFor();
  const short = await page
    .getByRole("main")
    .locator("a:visible,button:visible")
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => node.getBoundingClientRect().height < 44)
        .map((node) => node.getAttribute("aria-label") || node.textContent),
    );
  assert.deepEqual(short, []);
});

// #107. Resize a real browser viewport, without simulating any OS keyboard events.
// https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport
// https://playwright.dev/docs/api/class-page#page-set-viewport-size
test("the active reply caret stays visible as the mobile viewport shrinks", async (t) => {
  const { env, page, me: orgAdmin } = await open(t, true);
  const root = await publish(env, orgAdmin, opening("拍摄记录"));
  for (let i = 0; i < 6; i++)
    await publish(env, orgAdmin, { ...opening(`第 ${i + 1} 轮选片`), post: root.post });
  await page.goto(`${env.ORIGIN}/?post=${root.post}`);
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await page.getByRole("button", { name: "写回复" }).tap();
  await editor.fill("光线");
  await page.setViewportSize({ width: 375, height: 410 });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const caret = await editor.evaluate((el) => {
    const selection = window.getSelection();
    if (document.activeElement !== el || !selection?.rangeCount) return;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  });
  assert.ok(caret && caret.top >= 0 && caret.bottom <= 410, JSON.stringify(caret));
  const send = await page.getByRole("button", { name: "发送回复" }).boundingBox();
  assert.ok(
    send && send.height >= 44 && send.y >= 0 && send.y + send.height <= 410,
    JSON.stringify(send),
  );
  await capture(page, "short-reply");
  await page.getByText("第 1 轮选片", { exact: true }).scrollIntoViewIfNeeded();
  const first = await page.getByText("第 1 轮选片", { exact: true }).boundingBox();
  assert.ok(first && first.y >= 0 && first.y < 410);
});

// #107: a historical mention and citation are resolved even if absent from the current text.
test("version comparison resolves mentions and citations used only in the old version", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const writer = await bootstrap(env, messages);
  const colleagueId = (await home(env, await colleague(setup, writer))).me.id;
  const head = await publish(env, writer, opening("说明"));
  const early = await publish(env, writer, { ...opening("原始材料"), post: head.post });
  const update = await publish(env, writer, {
    ...opening(""),
    post: head.post,
    blocks: [
      {
        ...prose(""),
        data: [
          {
            kind: "paragraph",
            content: [
              { kind: "mention", member: colleagueId },
              { kind: "text", text: " 参考 " },
              { kind: "citation", entry: early.entry },
            ],
          },
        ],
      },
    ],
  });
  await revise(env, writer, { id: update.entry, version: 1, blocks: [prose("后来改成纯文字")] });
  await session(page, env.ORIGIN, writer);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "已编辑" }).click();
  const comparison = page.getByRole("dialog", { name: "编辑记录" });
  await comparison.getByText("后来改成纯文字").waitFor();
  assert.match(await comparison.innerText(), /@李澄/);
  assert.equal(await comparison.getByRole("button", { name: "帖内引用 #2" }).count(), 1);
});

// #103 and #107: a two-line Chinese title must remain distinguishable by its ending.
test("a two-line pinned title stays readable on a phone", async (t) => {
  const { env, page, me: member } = await open(t, true);
  const title = "春季联展第二轮打样意见汇总与时间安排（印刷组）";
  const head = await publish(env, member, { ...opening("南门集合"), title });
  await pin(env, member, { id: head.post, pinned: true });
  await page.goto(env.ORIGIN);
  const row = page.getByRole("link").filter({ hasText: title });
  const bounds = await row.boundingBox();
  const end = await row.getByText(title, { exact: true }).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().right;
  });
  assert.ok(bounds && end <= bounds.x + bounds.width);
});

// #107: an authorized Post list must restore the previous reading position after Back.
test("Back from a Post returns to its place in the Space list", async (t) => {
  const { env, page, me: member } = await open(t, true);
  for (let day = 10; day < 24; day++) await publish(env, member, opening(`布展第 ${day} 天`));
  await page.setViewportSize({ width: 375, height: 560 });
  await page.goto(env.ORIGIN);
  const target = page.getByRole("link", { name: /布展第 16 天/ });
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const before = await target.boundingBox();
  await target.tap();
  await page.getByRole("article").getByText("布展第 16 天").waitFor();
  await page.goBack();
  const after = await target.boundingBox();
  assert.ok(before && after && Math.abs(before.y - after.y) < 2, `${before?.y} to ${after?.y}`);
});

// #107 stories 25 and 27. At the end of a long discussion a general reply
// should not be attributed to the colleague whose reply happened to be last.
test("a reader at the end of a long discussion can address the whole Post in place", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const me = await bootstrap(env, messages);
  const writer = await colleague(setup, me);
  const { post } = await publish(env, writer, opening("明早的录音"));
  for (let n = 1; n <= 10; n++) await publish(env, writer, { ...opening(`走访第 ${n} 站`), post });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await page.getByText("走访第 10 站").waitFor();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const reply = page.getByRole("button", { name: "回复本帖", exact: true });
  await reply.waitFor();
  assert.ok(
    await reply.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    }),
  );
  await reply.tap();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("明早我也来。");
  await page.getByRole("button", { name: "发送回复" }).tap();
  const note = page.getByRole("article").filter({ hasText: "明早我也来。" });
  await note.getByText("#12", { exact: true }).waitFor();
  assert.doesNotMatch(await note.innerText(), /回复 #\d+/);
});

// #98 and #107. Following a reply relationship must not require a second,
// authored citation. The current discussion order stays intact.
test("the reply relation leads to the original Entry without an inline citation", async (t) => {
  const setup = await visit(t, true);
  const { env, page, messages } = setup;
  const me = await bootstrap(env, messages);
  const other = await colleague(setup, me);
  const { post } = await publish(env, me, opening("重听清单"));
  const { entry } = await publish(env, other, { ...opening("开头多留两秒钟。"), post });
  await publish(env, me, { ...opening("想听到船笛声吗？"), post, replyTo: entry });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}&order=newest`);
  const child = page.getByRole("article").filter({ hasText: "想听到船笛声吗？" });
  await child.getByText("回复 #2", { exact: true }).tap();
  await child.getByText("开头多留两秒钟。", { exact: true }).waitFor();
  await child.getByRole("button", { name: "跳到 #2" }).tap();
  await page.locator("article:focus").getByText("开头多留两秒钟。", { exact: true }).waitFor();
  assert.match(await page.getByRole("button", { name: "视图内排列" }).innerText(), /最新在前/);
});

test("continuing a list with Enter and leaving it at a blank item preserves the result", async (t) => {
  const { page, env } = await open(t);
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "发新帖" }).click();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.click();
  await page.keyboard.type("- ");
  for (const item of ["带上录音笔", "换一对电池"]) {
    await page.keyboard.insertText(item);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("七点集合。");
  await page.getByRole("button", { name: "发布帖子" }).click();
  const article = page.getByRole("article");
  await article.getByText("七点集合。", { exact: true }).waitFor();
  assert.deepEqual(await article.getByRole("listitem").allTextContents(), [
    "带上录音笔",
    "换一对电池",
  ]);
});
