import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { folder } from "../../src/drive.ts";
import { lock, publish } from "../../src/posts.ts";
import { trash } from "../../src/trash.ts";
import { opening } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { session, visit } from "./browser.ts";

async function journal(t: TestContext) {
  const setup = await visit(t, true);
  const { env, messages, page } = setup;
  const me = await bootstrap(env, messages);
  const { post } = await publish(env, me, opening("候船室口述"));
  for (let i = 1; i <= 40; i++) {
    await publish(env, me, { ...opening(`窗边第 ${i} 份记录`), post });
  }
  await session(page, env.ORIGIN, me);
  return { ...setup, me, post, url: `${env.ORIGIN}/?post=${post}` };
}

// #107: 30 replies per page, independent of #1. Continue at #32.
test("a page turn brings the first unread line into view, ready for the keyboard", async (t) => {
  const { page, url } = await journal(t);
  await page.setViewportSize({ width: 375, height: 560 });
  await page.goto(url);
  await page.getByRole("button", { name: "下一页" }).tap();
  const line = page.getByRole("article").filter({ hasText: "窗边第 31 份记录" });
  await line.waitFor();
  const bounds = await line.boundingBox();
  assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 560, JSON.stringify(bounds));
  assert.ok(await line.evaluate((el) => el.contains(document.activeElement)));
});

// #107: the cursor belongs to this filter. Keep the words out of shared URLs.
test("a filtered Table survives a page turn and reload without publishing the filter", async (t) => {
  const { page, url } = await journal(t);
  await page.goto(`${url}&view=table`);
  const field = page.getByRole("searchbox", { name: "筛选本帖回复" });
  await field.fill("窗边");
  await page.getByText("40 条回复", { exact: true }).waitFor();
  await page.getByRole("button", { name: "下一页" }).tap();
  const first = page.getByRole("button", { name: "回到 #32", exact: true });
  await first.waitFor();
  assert.doesNotMatch(decodeURIComponent(page.url()), /窗边/);
  await page.reload();
  await first.waitFor({ timeout: 3000 });
  assert.equal(await field.inputValue(), "窗边");
  assert.equal(await page.getByRole("button", { name: "回到 #2", exact: true }).count(), 0);
});

// #107: page cursors belong to their reader. A shared address identifies the content instead.
test("another authorized reader can open a copied page address at its first reply", async (t) => {
  const setup = await journal(t);
  const { page, url, me, env } = setup;
  const other = await colleague(setup, me);
  await page.goto(url);
  await page.getByRole("button", { name: "下一页" }).tap();
  const record = page.getByRole("article").filter({ hasText: "窗边第 31 份记录" });
  await record.waitFor();
  const shared = page.url();
  await session(page, env.ORIGIN, other);
  await page.goto(shared);
  await record.waitFor({ timeout: 3500 });
  const bounds = await record.boundingBox();
  assert.ok(bounds && bounds.y >= 0 && bounds.y < 812);
});

// #107: keep the return action with the visible first result after paging.
test("a Table page starts with its first result and can return to that reply", async (t) => {
  const { page, url } = await journal(t);
  await page.setViewportSize({ width: 375, height: 560 });
  await page.goto(`${url}&view=table`);
  await page.getByRole("button", { name: "下一页" }).tap();
  const line = page.getByText("窗边第 31 份记录", { exact: true });
  await line.waitFor();
  const bounds = await line.boundingBox();
  assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height < 560, JSON.stringify(bounds));
  await page.getByRole("button", { name: "回到 #32", exact: true }).tap();
  await page.locator("article:focus").filter({ hasText: "窗边第 31 份记录" }).waitFor();
});

// #107: make the posted reply visible even if a cursor page separates it from the author.
test("a reply sent from the first page of a long discussion is visible at its own number", async (t) => {
  const { page, url } = await journal(t);
  await page.goto(url);
  await page.getByRole("button", { name: "写回复" }).tap();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("还有一段是从二楼录的。");
  await page.getByRole("button", { name: "发送回复" }).tap();
  const own = page.getByRole("article").filter({ hasText: "还有一段是从二楼录的。" });
  await own.getByText("#42", { exact: true }).waitFor({ timeout: 3500 });
  const box = await own.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height < 813, JSON.stringify(box));
});

// #107: a text reply is a real contribution even when Gallery can't display it.
test("a text-only reply sent from Gallery has a way back to the exact contribution", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const { post } = await publish(env, me, opening("桥西"));
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").tap();
  await button("撰写方式").tap();
  await button("常规撰写").tap();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("底片在我这里。");
  await button("发送回复").tap();
  await page.getByText(/1 条回复没有图片/).waitFor();
  assert.equal(await button("查看刚发的回复").count(), 1);
  await button("查看刚发的回复").tap();
  await page.locator("article:focus").getByText("底片在我这里。").waitFor();
});

// #107: a short first line doesn't make a multi-paragraph opening short.
test("a long opening with a short first line folds independently of the view", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const paragraphs = [
    "序言",
    "先从江面开始。",
    "天要亮了。",
    "点一下灯。",
    "把风声收进来。",
    "等脚步走远。",
    "转到早市。",
    "最后留下两秒钟。",
  ];
  const { post } = await publish(env, me, {
    ...opening(""),
    blocks: [
      {
        id: crypto.randomUUID(),
        schemaVersion: 1,
        type: "prose",
        data: paragraphs.map((text) => ({ kind: "paragraph", content: [{ kind: "text", text }] })),
      },
    ],
  });
  await publish(env, me, { ...opening("就按这个顺序来。"), post });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const end = page.getByText("最后留下两秒钟。");
  await end.waitFor();
  const fold = page.getByRole("button", { name: "收起主帖" });
  assert.equal(await fold.count(), 1);
  await fold.tap();
  assert.ok(await end.isHidden());
  assert.equal(await page.getByText("序言", { exact: true }).count(), 1);
  assert.equal(await page.getByRole("heading", { name: "序言" }).count(), 0);
  await page.getByText("就按这个顺序来。").waitFor();
  await page.getByRole("button", { name: "表格", exact: true }).tap();
  const expand = page.getByRole("button", { name: "展开主帖" });
  const table = page.getByRole("table", { name: "本帖回复" });
  await table.waitFor();
  await expand.tap();
  await end.waitFor();
  await page.goBack();
  await table.waitFor({ state: "hidden" });
  assert.ok(await expand.isVisible());
  await page.goForward();
  await table.waitFor();
  await end.waitFor();
});

// #107: an empty view must not suggest work that a lock forbids.
test("a locked empty Gallery offers a readable destination instead of a reply", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const author = await bootstrap(env, messages);
  const { post } = await publish(env, author, opening("路线存档"));
  await lock(env, author, { id: post, locked: true });
  await session(page, env.ORIGIN, author);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  await page.getByText(/帖子已锁定/).waitFor();
  assert.doesNotMatch(await page.getByRole("main").innerText(), /回复中添加/);
  await page.getByRole("button", { name: "查看讨论" }).tap();
  await page.getByRole("button", { name: "讨论", exact: true, pressed: true }).waitFor();
});

// #92, #98: identify the object before deciding how to moderate it.
test("a steward can identify the Post before confirming a lock", async (t) => {
  const { env, messages, page } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const { post } = await publish(env, me, { ...opening("先留两秒空白。"), title: "江边的空镜" });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("帖子操作").tap();
  await button("锁定帖子").tap();
  const dialog = page.getByRole("dialog", { name: "锁定帖子" });
  assert.match(await dialog.innerText(), /江边的空镜/);
  await button("取消").tap();
  await button("写回复").waitFor();
});

// #92 and #107: preserve the disambiguating context through destructive confirmation.
test("Trash confirmation keeps the selected reply tied to its Post", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  for (const title of ["早市", "渡口"]) {
    const { post } = await publish(env, me, { ...opening("六点见"), title });
    const { entry } = await publish(env, me, { ...opening("收到"), post });
    await trash(env, me, { kind: "entry", id: entry });
  }
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?tab=manage&trash=1`);
  const remove = page.getByRole("button", { name: "永久删除", exact: true });
  await remove.last().waitFor();
  const target = page.getByRole("group", { name: /渡口/ });
  assert.equal(await target.count(), 1);
  await target.getByRole("button", { name: "永久删除", exact: true }).tap();
  const popup = page.getByRole("dialog");
  assert.match(await popup.innerText(), /渡口/);
  assert.ok(
    await popup
      .getByRole("button", { name: "取消" })
      .evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press("Escape");
  assert.equal(await remove.count(), 2);
});

// #107 uses a 2 px ring with a 2 px offset. Layout may round by half a pixel.
test("Tab to Send keeps its full focus ring within a short viewport", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const { post } = await publish(env, owner, opening("最后再核对一遍。"));
  await publish(env, owner, { ...opening("“东口”改成“江边入口”。"), post });
  await session(page, env.ORIGIN, owner);
  await page.setViewportSize({ width: 960, height: 480 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await page.getByRole("button", { name: "写回复" }).click();
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.fill("门牌也改好了。");
  await editor.evaluate((el) => el.scrollIntoView({ block: "end" }));
  const send = page.getByRole("button", { name: "发送回复", exact: true });
  for (let i = 0; i < 12 && !(await send.evaluate((el) => el.matches(":focus-visible"))); i++)
    await page.keyboard.press("Tab");
  assert.ok(await send.evaluate((el) => el.matches(":focus-visible")));
  const rect = await send.boundingBox();
  assert.ok(rect && rect.y + rect.height <= 480 - 3.5, JSON.stringify(rect));
});

// #107: a punctuation mark closing the preceding phrase stays off the left margin.
test("Chinese punctuation after a long mobile link stays with the sentence", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const owner = await bootstrap(env, messages);
  const url = `https://press.example.org/archive/2026/${"edition03".repeat(9)}`;
  const { post } = await publish(env, owner, {
    ...opening(""),
    blocks: [
      {
        id: crypto.randomUUID(),
        type: "prose",
        schemaVersion: 1,
        data: [
          {
            kind: "paragraph",
            content: [
              { kind: "text", text: "样稿原件附在这里，请比较 " },
              { kind: "web", id: crypto.randomUUID(), url, label: url },
              { kind: "text", text: "，并确认印刷时间。" },
            ],
          },
        ],
      },
    ],
  });
  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const link = page.getByRole("link", { name: url, exact: true });
  assert.equal(await link.getAttribute("href"), url);
  const closing = page.getByText("，并确认印刷时间。", { exact: true });
  const offset = await closing.evaluate((el) => {
    const range = document.createRange();
    const paragraph = el.closest("p");
    if (!el.firstChild || !paragraph) throw new Error("Missing paragraph or closing punctuation");
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, 1);
    return range.getBoundingClientRect().left - paragraph.getBoundingClientRect().left;
  });
  assert.ok(offset > 0);
});

// #107 and #104: a reply target in the Table isn't the discussion itself.
test("a Table deep link still returns to that reply in Discussion", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const { post } = await publish(env, me, opening("借一只话筒"));
  const { entry } = await publish(env, me, { ...opening("小厅里有一只。"), post });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table&target=${entry}`);
  await page.getByRole("button", { name: "回到 #2", exact: true }).tap();
  await page
    .getByRole("button", { name: "讨论", exact: true, pressed: true })
    .waitFor({ timeout: 3000 });
  const original = page.getByRole("article").filter({ hasText: "小厅里有一只。" });
  await original.waitFor();
  assert.ok(await original.evaluate((el) => el === document.activeElement));
});

// #107: Back resumes reading, even after a shorter page temporarily limits scroll.
test("Back from a short last page restores the end of the long page", async (t) => {
  const { page, url } = await journal(t);
  await page.setViewportSize({ width: 375, height: 560 });
  await page.goto(url);
  const next = page.getByRole("button", { name: "下一页" });
  await next.evaluate((el) => el.scrollIntoView({ block: "end" }));
  const last = page.getByText("窗边第 30 份记录", { exact: true });
  const before = await last.boundingBox();
  assert.ok(before && before.y > 0 && before.y < 560);
  await next.tap();
  await page.getByText("窗边第 31 份记录", { exact: true }).waitFor();
  await page.goBack();
  await last.waitFor();
  const after = await last.boundingBox();
  assert.ok(after && Math.abs(after.y - before.y) < 2, JSON.stringify({ before, after }));
});

// #107. An empty discussion has finished loading and the author can start a reply.
test("an empty discussion explains its state until the Member starts writing", async (t) => {
  const { env, messages, page } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const { post } = await publish(env, me, opening("第一张照片"));
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const start = page.getByRole("button", { name: "写回复", exact: true });
  await start.waitFor();
  const empty = page.getByText(/还没有回复/);
  assert.equal(await empty.count(), 1);
  await start.tap();
  await page.getByRole("textbox", { name: "正文", exact: true }).waitFor();
  assert.equal(await empty.count(), 0);
  await page.getByRole("button", { name: "取消", exact: true }).tap();
  await empty.waitFor();
});

// #107 stories 32–34. The single match sits deep in the complete discussion.
test("a filtered result returns to the visible reply after its neighbors arrive", async (t) => {
  const { page, url } = await journal(t);
  await page.setViewportSize({ width: 375, height: 560 });
  await page.goto(`${url}&view=table`);
  await page.getByRole("searchbox", { name: "筛选本帖回复" }).fill("第 28 份");
  await page.getByText("1 条回复", { exact: true }).waitFor();
  await page.getByRole("button", { name: "回到 #29", exact: true }).tap();
  await page.getByText("窗边第 27 份记录", { exact: true }).waitFor();
  await page.getByText("窗边第 29 份记录", { exact: true }).waitFor();
  const reply = page.getByRole("article").filter({ hasText: "窗边第 28 份记录" });
  await reply.and(page.locator(":focus")).waitFor();
  const box = await reply.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 560, JSON.stringify(box));
});

function folderReply(post: string, target: string) {
  return {
    ...opening(""),
    post,
    blocks: [
      {
        type: "reference",
        id: crypto.randomUUID(),
        schemaVersion: 1,
        data: { kind: "folder", target },
      },
    ],
  };
}

// #107. A visit to Drive must leave a reader's place in a collapsed discussion intact.
test("Back to a collapsed opening resumes the exact Drive link in its reply", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const title = "周末采集手册";
  const dir = await folder(env, me, { space: "commons", name: "录音底稿" });
  const { post } = await publish(env, me, {
    ...opening("这部分是很长的准备说明。".repeat(180)),
    title,
  });
  await publish(env, me, { ...opening("东岸那一排请大家现场核对后再补上。".repeat(64)), post });
  await publish(env, me, folderReply(post, dir.id));
  await publish(env, me, { ...opening("西岸要等下周。".repeat(80)), post });
  await session(page, env.ORIGIN, me);
  await page.goto(env.ORIGIN);
  const subject = page.getByRole("link", { name: title });
  await subject.press("Enter");
  await page.getByRole("button", { name: "收起主帖" }).tap();
  const link = page.getByRole("link", { name: "在网盘中打开录音底稿" });
  await link.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const top = await link.evaluate((el) => el.getBoundingClientRect().top);
  await link.press("Enter");
  await page.getByRole("navigation", { name: "当前位置" }).getByText("录音底稿").waitFor();
  await page.goBack();
  await link.waitFor();
  const after = await link.evaluate((el) => ({
    top: el.getBoundingClientRect().top,
    focused: document.activeElement === el,
  }));
  const folded = await page.getByRole("button", { name: "展开主帖" }).isVisible();
  assert.ok(
    folded && after.focused && Math.abs(top - after.top) < 2,
    JSON.stringify({ folded, top, after }),
  );
  await page.goBack();
  await subject.waitFor();
  assert.ok(await subject.evaluate((el) => document.activeElement === el));
});

// #107. A matching address in a different reply is not a replacement for a removed origin.
test("Back never focuses another reply linking to the same Folder", async (t) => {
  const { page, env, messages } = await visit(t);
  const me = await bootstrap(env, messages);
  const dir = await folder(env, me, { space: "commons", name: "备用录音" });
  const { post } = await publish(env, me, opening("核对来源"));
  await publish(env, me, folderReply(post, dir.id));
  const original = await publish(env, me, folderReply(post, dir.id));
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const links = page.getByRole("link", { name: "在网盘中打开备用录音" });
  await links.nth(1).press("Enter");
  await page.getByRole("navigation", { name: "当前位置" }).getByText("备用录音").waitFor();
  await trash(env, me, { kind: "entry", id: original.entry });
  await page.goBack();
  await links.waitFor();
  assert.equal(await links.count(), 1);
  assert.ok(await links.evaluate((el) => document.activeElement !== el));
});

// The source can move below the viewport while a Member is looking at Drive.
test("Back restores a reply's position even when new replies move it", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  const dir = await folder(env, me, { space: "commons", name: "南岸样片" });
  const { post } = await publish(env, me, opening("两种构图"));
  await publish(env, me, { ...opening("先说下我在船上看到的景色。".repeat(65)), post });
  await publish(env, me, folderReply(post, dir.id));
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}&order=newest`);
  const link = page.getByRole("link", { name: "在网盘中打开南岸样片" });
  const top = await link.evaluate((el) => el.getBoundingClientRect().top);
  await link.press("Enter");
  await page.getByRole("navigation", { name: "当前位置" }).getByText("南岸样片").waitFor();
  await publish(env, me, { ...opening("下午的第一趟还有船，回来我会再带一份。".repeat(78)), post });
  await page.goBack();
  await link.waitFor();
  const after = await link.evaluate((el) => ({
    top: el.getBoundingClientRect().top,
    focused: document.activeElement === el,
  }));
  assert.ok(after.focused && Math.abs(top - after.top) < 2, JSON.stringify({ top, after }));
});
