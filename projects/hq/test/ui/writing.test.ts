import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Locator } from "playwright";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { google, png } from "../provider.ts";
import { bootstrap } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

async function weightOf(target: Locator, phrase: string) {
  return target.evaluate((container, text) => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.includes(text) && node.parentElement)
        return Number(getComputedStyle(node.parentElement).fontWeight);
    }
    throw Error(`Missing text: ${text}`);
  }, phrase);
}

const photo = { name: "清晨的渡口.png", mimeType: "image/png", buffer: Buffer.from(png) };

async function writing(t: TestContext, phone = false) {
  const setup = await visit(t, phone);
  const { page, env, messages } = setup;
  const me = await bootstrap(env, messages);
  const { post } = await publish(env, me, opening("周六的第一班船"));
  await session(page, env.ORIGIN, me);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await button("写回复").click();
  const body = page.getByRole("textbox", { name: "正文", exact: true });
  await body.waitFor();
  return { ...setup, button, body, me, post };
}

// #107, stories 31 and 35. Recognize the selected photo after a local draft is restored.
test("a photo stays recognizable on reopening an unpublished draft", async (t) => {
  const { page, button } = await writing(t, true);
  google(t);
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
  await page.getByLabel("图片说明").fill("天刚亮");
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await button("取消").tap();
  await page.reload();
  await button("写回复").tap();
  await page.getByLabel("图片说明").waitFor();
  await capture(page, "reopen-photo");
  const image = page.getByRole("img", { name: photo.name, exact: true });
  await image.waitFor({ timeout: 3000 });
  await image.evaluate((image: HTMLImageElement) => image.decode());
  assert.equal(await page.getByLabel("图片说明").inputValue(), "天刚亮");
});

test("a selection and Markdown give the same bold result, with visible state and undo", async (t) => {
  const { page, button, body } = await writing(t);
  await body.fill("渡口");
  await page.keyboard.press("Control+a");
  const normal = await weightOf(body, "渡口");
  const bold = button("加粗");
  await bold.waitFor({ timeout: 2500 });
  await bold.click();
  assert.ok((await weightOf(body, "渡口")) > normal);
  assert.equal(await bold.getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Control+z");
  assert.equal(await weightOf(body, "渡口"), normal);
  assert.equal(await bold.getAttribute("aria-pressed"), "false");
  await page.keyboard.press("End");
  await page.keyboard.type("**");
  await page.keyboard.insertText("清晨");
  await page.keyboard.type("**");
  assert.ok((await weightOf(body, "清晨")) > normal);
  await button("发送回复").click();
  const message = page.getByRole("article").filter({ hasText: "渡口清晨" });
  await message.waitFor();
  assert.ok((await weightOf(message, "清晨")) > (await weightOf(message, "渡口")));
});

test("a heading shortcut in a reply leaves no picker open, and citation dismissal returns to writing", async (t) => {
  const { page, button, body } = await writing(t);
  await page.keyboard.type("## ");
  await page.keyboard.insertText("出发");
  await body.getByRole("heading", { name: "出发" }).waitFor({ timeout: 3000 });
  assert.equal(await button("引用 #1").count(), 0);
  await page.keyboard.press("Enter");
  await button("# 帖内引用").click();
  await button("引用 #1").waitFor();
  await page.keyboard.press("Escape");
  await button("引用 #1").waitFor({ state: "detached", timeout: 2000 });
  await page.keyboard.insertText("清晨六点");
  assert.match(await body.innerText(), /出发\s*清晨六点/);
});

test("loading the rest of a long Post keeps the focused citation selectable", async (t) => {
  const { page, body, button } = await writing(t);
  const release = Promise.withResolvers<void>();
  const loading = page.getByRole("status").filter({ hasText: "正在读取引用" });
  await page.route(
    "**/api/citations",
    async (route) => {
      const response = await route.fetch();
      const rows = await response.json();
      const replies = Array.from({ length: 256 }, (_, i) => ({
        id: crypto.randomUUID(),
        seq: i + 2,
        summary: `渡口记录 ${i + 2}`,
      }));
      await release.promise;
      await route.fulfill({ json: [...rows, ...replies] });
    },
    { times: 1 },
  );
  try {
    await button("# 帖内引用").click();
    await button("引用 #1").waitFor();
    await loading.waitFor();
    await page.keyboard.press("Tab");
  } finally {
    release.resolve();
  }
  await button("引用 #257").waitFor();
  await button("引用 #2").waitFor();
  await loading.waitFor({ state: "detached" });
  assert.ok(
    await button("引用 #1").evaluate((el) => {
      const box = el.getBoundingClientRect();
      return (
        el === document.activeElement &&
        el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      );
    }),
  );
  await page.keyboard.press("Enter");
  assert.equal((await body.innerText()).trim(), "#1");
  assert.ok(await body.evaluate((el) => el === document.activeElement));
});

test("adjacent citations have separate targets without changing the sentence or shifting the editor", async (t) => {
  const { page, button, body } = await writing(t, true);
  await body.fill("比较");
  await page.keyboard.press("End");
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))),
  );
  const top = (await body.boundingBox())?.y;
  await button("# 帖内引用").tap();
  await button("引用 #1").waitFor();
  assert.equal((await body.boundingBox())?.y, top);
  await button("引用 #1").tap();
  await button("# 帖内引用").tap();
  await button("引用 #1").tap();
  await page.keyboard.insertText("。");
  assert.equal(await body.innerText(), "比较#1#1。");
  await capture(page, "adjacent-citations");
  const words = body.getByText("#1", { exact: true });
  const a = await words.first().boundingBox(),
    b = await words.last().boundingBox();
  assert.ok(a && b && a.x + a.width < b.x, JSON.stringify({ a, b }));
  await button("发送回复").tap();
  const reply = page.getByRole("article").filter({ hasText: "比较" });
  const targets = reply.getByRole("button", { name: "帖内引用 #1" });
  await targets.last().waitFor();
  assert.equal(await targets.count(), 2);
  const first = await targets.first().boundingBox(),
    second = await targets.last().boundingBox();
  assert.ok(first && second && first.x + first.width < second.x);
});

test("an author can add a source to one selected photo without leaving the reply", async (t) => {
  const { page, button, body } = await writing(t, true);
  google(t);
  await body.fill("坐第一班船。");
  const second = { ...photo, name: "返回北岸.png" };
  await page.getByLabel("添加附件", { exact: true }).setInputFiles([photo, second]);
  const add = button("添加来源");
  await add.last().waitFor({ timeout: 2500 });
  await add.last().tap();
  await page.getByLabel("来源网址").fill("https://example.org/north");
  await page.getByLabel("图片说明").last().fill("返程");
  await button("发送回复").tap();
  const reply = page.getByRole("article").filter({ hasText: "坐第一班船。" });
  const pictures = reply.getByRole("figure");
  await pictures.last().getByRole("link").waitFor();
  assert.equal(await pictures.count(), 2);
  assert.equal(await pictures.first().getByRole("link").count(), 0);
  assert.equal(
    await pictures.last().getByRole("link").getAttribute("href"),
    "https://example.org/north",
  );
  assert.match(await pictures.last().innerText(), /返程/);
});

test("a gallery reply keeps full writing tools and expands photo source without mode switches", async (t) => {
  const { page, button, env, post, body } = await writing(t, true);
  google(t);
  await button("取消").tap();
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  await button("写回复").tap();
  await button("添加附件").waitFor();
  assert.equal(await button("撰写方式").count(), 0);
  await body.fill("听潮");
  await page.keyboard.press("Control+a");
  await button("加粗").waitFor({ timeout: 2000 });
  await button("加粗").tap();
  assert.ok((await weightOf(body, "听潮")) >= 600);
  await button("# 帖内引用").waitFor();
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
  await page.getByLabel("来源网址", { exact: true }).waitFor();
});

test("inserting a photo at the caret keeps both sides and continues after the picture", async (t) => {
  const { page, body, button } = await writing(t);
  google(t);
  await body.click();
  await page.keyboard.insertText("出发。到岸。");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => window.getSelection()?.focusOffset), 3);
  const choose = page.waitForEvent("filechooser");
  await button("添加附件").click();
  await (await choose).setFiles(photo);
  await button("发送回复").waitFor();
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await page.keyboard.insertText("经过旧桥。");
  await button("发送回复").click();
  const reply = page.getByRole("article").filter({ hasText: "出发。" });
  await reply.getByText(photo.name, { exact: true }).first().waitFor();
  assert.match(await reply.innerText(), /出发。\s*清晨的渡口\.png.*经过旧桥。到岸。/s);
});

test("pasting a screenshot puts it between passages and retains a visible caption", async (t) => {
  const { page, body, button, env } = await writing(t);
  google(t);
  await body.click();
  await page.keyboard.insertText("对照这张图。");
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.evaluate(
    async (bytes) => {
      const file = new Blob([new Uint8Array(bytes)], { type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": file })]);
    },
    [...photo.buffer],
  );
  await page.keyboard.press("Control+v");
  await page.getByLabel("图片说明", { exact: true }).waitFor({ timeout: 3000 });
  await page.keyboard.insertText("船在右侧。");
  await page.getByLabel("图片说明", { exact: true }).fill("开船时间");
  await button("发送回复").click();
  const reply = page.getByRole("article").filter({ hasText: "对照这张图。" });
  await reply.getByRole("figure").waitFor();
  assert.match(await reply.innerText(), /对照这张图。.*开船时间.*船在右侧。/s);
});

test("a mobile author reorders a picture with its source and can cancel an earlier move", async (t) => {
  const { page, body, button } = await writing(t, true);
  google(t);
  await body.fill("看远处的灯。");
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
  await page.getByLabel("图片说明").fill("第一班船");
  await button("添加来源").tap();
  await page.getByLabel("来源网址").fill("https://example.org/note");
  await page.getByRole("textbox", { name: "正文 2", exact: true }).fill("对面是北岸。");
  await button("调整顺序").waitFor({ timeout: 2500 });
  await button("调整顺序").tap();
  const order = page.getByRole("dialog", { name: "调整顺序" });
  await order.getByRole("button", { name: "上移清晨的渡口.png" }).tap();
  await order.getByRole("button", { name: "取消" }).tap();
  await button("调整顺序").tap();
  await order.getByRole("button", { name: "上移清晨的渡口.png" }).tap();
  await order.getByRole("button", { name: "完成" }).tap();
  await button("取消").tap();
  await page.reload();
  await button("写回复").tap();
  await button("发送回复").tap();
  const result = page.getByRole("article").filter({ hasText: "对面是北岸。" });
  const source = result.getByRole("figure").getByRole("link");
  await source.waitFor();
  assert.equal(await source.getAttribute("href"), "https://example.org/note");
  assert.match(await result.innerText(), /第一班船.*看远处的灯。.*对面是北岸。/s);
});

test("undoing removal restores the specific file without undoing newer writing", async (t) => {
  const { page, body, button } = await writing(t);
  google(t);
  await body.fill("出发。");
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
  await page.getByLabel("图片说明").fill("船舱");
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  const next = page.getByRole("textbox", { name: "正文 2", exact: true });
  await next.fill("到岸。");
  await button("移除清晨的渡口.png").click();
  await next.fill("到岸，见到老周。");
  await button("撤销移除").waitFor({ timeout: 2500 });
  await button("撤销移除").click();
  await button("发送回复").click();
  const reply = page.getByRole("article").filter({ hasText: "见到老周。" });
  await reply.getByRole("figure").waitFor();
  assert.match(await reply.innerText(), /出发。.*船舱.*到岸，见到老周。/s);
});

test("the preview and the posted reply keep the same reading order and caption", async (t) => {
  const { page, body, button } = await writing(t, true);
  google(t);
  await body.fill("留意");
  await button("# 帖内引用").tap();
  await button("引用 #1").tap();
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
  await page.getByLabel("图片说明").fill("渡口的灯");
  await button("添加来源").tap();
  await page.getByLabel("来源网址").fill("https://example.org/lights");
  const end = page.getByRole("textbox", { name: "正文 2", exact: true });
  await end.fill("我喜欢这一张");
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await button("预览").waitFor({ timeout: 2500 });
  await button("预览").tap();
  const preview = page.getByRole("dialog", { name: "预览", exact: true });
  const order = /留意\s*#1.*渡口的灯.*example\.org.*我喜欢这一张/s;
  await preview.getByRole("img", { name: photo.name }).waitFor();
  assert.match(await preview.innerText(), order);
  assert.equal(await preview.getByRole("button", { name: /复制到网盘/ }).count(), 0);
  assert.equal(await page.getByRole("article").filter({ hasText: "留意" }).count(), 0);
  await preview.getByRole("button", { name: "继续编辑" }).tap();
  await page.keyboard.insertText("。");
  assert.equal(await end.innerText(), "我喜欢这一张。");
  await button("发送回复").tap();
  const published = page.getByRole("article").filter({ hasText: "留意" });
  await published.getByText("我喜欢这一张。").waitFor();
  assert.match(await published.innerText(), order);
});

test("typing immediately after a mention or web link goes into the same paragraph", async (t) => {
  const { page, body, button } = await writing(t);
  await button("@ 提及成员").click();
  await page.getByRole("dialog").getByRole("button", { name: /李文/ }).click();
  await page.keyboard.insertText("，请看");
  assert.equal(await body.innerText(), "@李文，请看");
  await button("网页链接").click();
  await page.getByLabel("网址", { exact: true }).fill("https://example.org/site");
  await button("插入链接").click();
  await page.keyboard.insertText("。");
  assert.equal(await body.innerText(), "@李文，请看example.org。");
});

test("a removed picture does not leave its dedicated source behind on draft recovery", async (t) => {
  const { page, button, body } = await writing(t);
  google(t);
  await button("取消").click();
  await button("主帖操作").click();
  await button("编辑").click();
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
  await button("添加来源").click();
  await page.getByLabel("来源网址", { exact: true }).fill("https://example.org/shore");
  await button("保存修改").click();
  await page.getByRole("link", { name: /example.org/ }).waitFor();
  await button("主帖操作").click();
  await button("编辑").click();
  await button("移除清晨的渡口.png").click();
  await button("取消").click();
  await page.reload();
  await button("主帖操作").click();
  await button("编辑").click();
  await body.waitFor();
  assert.doesNotMatch(
    (await page.getByRole("textbox", { name: /^正文/ }).allInnerTexts()).join(""),
    /example\.org/,
  );
  await button("保存修改").click();
  await body.waitFor({ state: "detached" });
  await page.reload();
  await button("主帖操作").waitFor();
  const result = page.getByRole("article").first();
  assert.match(await result.innerText(), /周六的第一班船/);
  assert.equal(await result.getByRole("link", { name: /example.org/ }).count(), 0);
});

test("a damaged image shows a preview failure and can be removed without losing text", async (t) => {
  const { page, button, body } = await writing(t);
  google(t);
  await body.fill("保留这一句。");
  await page
    .getByLabel("添加附件", { exact: true })
    .setInputFiles({ ...photo, buffer: photo.buffer.subarray(0, 12) });
  await page.getByText("无法预览图片", { exact: true }).waitFor({ timeout: 2500 });
  await button("移除清晨的渡口.png").click();
  assert.equal(await body.innerText(), "保留这一句。");
});

test("the last line of a long post stays visible together with formatting tools", async (t) => {
  const { page, button, body } = await writing(t, true);
  await button("取消").tap();
  await page.getByRole("link", { name: "帖子", exact: true }).tap();
  await button("发新帖").tap();
  await page.setViewportSize({ width: 375, height: 510 });
  await body.tap();
  await page.keyboard.insertText("桥下的水声比第一版清楚，可以留到散场。".repeat(38));
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("结尾留白。");
  await page.keyboard.press("End");
  const line = await body.getByText("结尾留白。", { exact: true }).boundingBox();
  const bold = await button("加粗").boundingBox();
  assert.ok(
    line && bold && bold.y >= 0 && bold.y + bold.height < line.y && line.y + line.height <= 510,
    JSON.stringify({ line, bold }),
  );
});

test("mentions and citations moved intact to the other side of an inserted image stay readable", async (t) => {
  const { page, button, body } = await writing(t);
  google(t);
  await body.click();
  await page.keyboard.insertText("交给");
  await button("@ 提及成员").click();
  await page.getByRole("dialog").getByRole("button", { name: /李文/ }).click();
  await button("# 帖内引用").click();
  await button("引用 #1").click();
  const beforeCaret = () =>
    body.evaluate((el) => {
      const selection = window.getSelection()?.getRangeAt(0).cloneRange();
      selection?.setStart(el, 0);
      return selection?.toString();
    });
  for (let i = 0; i < 8 && (await beforeCaret()) !== "交给"; i++)
    await page.keyboard.press("ArrowLeft");
  assert.equal(await beforeCaret(), "交给");
  const picked = page.waitForEvent("filechooser");
  await button("添加附件").click();
  await (await picked).setFiles(photo);
  const next = page.getByRole("textbox", { name: "正文 2", exact: true });
  await next.waitFor();
  assert.match(await next.innerText(), /@李文\s*#1/);
  await button("预览").click();
  assert.match(
    await page.getByRole("dialog", { name: "预览", exact: true }).innerText(),
    /@李文\s*#1/,
  );
});

test("a reply awaiting confirmation cannot accept edits that would disappear on success", async (t) => {
  const { page, body, button } = await writing(t);
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/publish",
    async (route) => {
      const response = await route.fetch();
      pending.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await body.fill("请用第二版。");
    await button("发送回复").click();
    await pending.promise;
    assert.equal(await body.isEditable(), false);
    assert.equal(await button("取消").isEnabled(), false);
    assert.equal(await page.getByRole("button", { name: /正在发送|发送中/ }).isEnabled(), false);
  } finally {
    release.resolve();
  }
  const reply = page.getByRole("article").filter({ hasText: "请用第二版。" });
  await reply.waitFor();
  assert.equal(await reply.count(), 1);
});

test("plain text formatting cannot silently erase a member from the paragraph", async (t) => {
  const { page, body, button } = await writing(t);
  await button("@ 提及成员").click();
  await page.getByRole("dialog").getByRole("button", { name: /李文/ }).click();
  await page.keyboard.insertText(" 一起去。");
  assert.equal(await button("清单").isEnabled(), false);
  await button("更多格式").click();
  assert.equal(await button("代码段").isEnabled(), false);
  await page.keyboard.press("Escape");
  await body.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("[ ] ");
  assert.match(await body.innerText(), /@李文/);
  await button("发送回复").click();
  const reply = page.getByRole("article").filter({ hasText: "一起去。" });
  await reply.getByText("@李文", { exact: true }).waitFor();
});

test("a PNG without a filename extension is still a picture in preview and discussion", async (t) => {
  const { page, button } = await writing(t);
  google(t);
  await page
    .getByLabel("添加附件", { exact: true })
    .setInputFiles({ ...photo, name: "摆渡", mimeType: "application/octet-stream" });
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await page.getByLabel("图片说明", { exact: true }).waitFor({ timeout: 2000 });
  await page.getByLabel("图片说明", { exact: true }).fill("对岸");
  await button("预览").click();
  await page.getByRole("dialog").getByRole("figure").getByText("对岸").waitFor();
  await button("继续编辑").click();
  await button("发送回复").click();
  await page.getByRole("article").getByRole("figure").getByText("对岸").waitFor();
});

test("undo respects text preceding another picture added after the removal", async (t) => {
  const { page, button, body } = await writing(t);
  google(t);
  await body.fill("这是第一张。");
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await page.getByRole("textbox", { name: "正文 2", exact: true }).fill("已经靠岸。");
  await button("移除清晨的渡口.png").click();
  await body.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("这是第一张。");
  for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowLeft");
  const choose = page.waitForEvent("filechooser");
  await button("添加附件").click();
  await (await choose).setFiles({ ...photo, name: "开头.png" });
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await button("撤销移除").click();
  await button("预览").click();
  const preview = page.getByRole("dialog", { name: "预览", exact: true });
  assert.match(
    await preview.innerText(),
    /这是第.*开头\.png.*一张。.*清晨的渡口\.png.*已经靠岸。/s,
  );
});

test("the title of a new post reads like the published title in preview", async (t) => {
  const { page, button, body } = await writing(t, true);
  await button("取消").tap();
  await page.getByRole("link", { name: "帖子", exact: true }).tap();
  await button("发新帖").tap();
  const title = "去江边，录一段雾里的汽笛";
  await page.getByRole("textbox", { name: /^标题/ }).fill(title);
  await body.fill("我们在北岸见。");
  await button("预览").tap();
  const heading = page.getByRole("heading", { name: title, exact: true });
  const font = () =>
    heading.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).fontFamily]);
  const seen = await font();
  await button("继续编辑").tap();
  await button("发布帖子").tap();
  await page.getByRole("article").getByText("我们在北岸见。").waitFor({ timeout: 4000 });
  assert.deepEqual(seen, await font());
});

test("dismissing the draft outside its preview returns to the caret", async (t) => {
  const { page, body, button } = await writing(t);
  await body.fill("第二班船");
  await button("预览").click();
  const preview = page.getByRole("dialog", { name: "预览", exact: true });
  await preview.waitFor();
  await page.mouse.click(4, 4);
  await preview.waitFor({ state: "hidden", timeout: 2000 });
  await page.keyboard.insertText("靠岸");
  assert.equal(await body.innerText(), "第二班船靠岸");
});

test("a whole selection matches the current paragraph format on a phone", async (t) => {
  const { page, body, button } = await writing(t, true);
  await body.fill("雨里的码头");
  await page.keyboard.press("Control+a");
  await button("更多格式").tap();
  await button("小标题").tap();
  const heading = body.getByRole("heading", { name: "雨里的码头" });
  await heading.waitFor();
  await button("更多格式").tap();
  assert.equal(await button("小标题").getAttribute("aria-pressed"), "true");
  await button("小标题").tap();
  assert.equal(await heading.count(), 0);
  assert.equal(await body.innerText(), "雨里的码头");
});
