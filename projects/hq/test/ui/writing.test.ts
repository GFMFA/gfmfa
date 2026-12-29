import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { google, png } from "../provider.ts";
import { bootstrap } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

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
  const bold = button("加粗");
  await bold.waitFor({ timeout: 2500 });
  await bold.click();
  assert.equal(await body.locator("strong").innerText(), "渡口");
  assert.equal(await bold.getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Control+z");
  assert.equal(await body.locator("strong").count(), 0);
  assert.equal(await bold.getAttribute("aria-pressed"), "false");
  await page.keyboard.press("End");
  await page.keyboard.type("**");
  await page.keyboard.insertText("清晨");
  await page.keyboard.type("**");
  assert.equal(await body.locator("strong").innerText(), "清晨");
  await button("发送回复").click();
  const message = page.getByRole("article").filter({ hasText: "渡口清晨" });
  await message.getByText("清晨", { exact: true }).waitFor();
  assert.equal(await message.locator("strong").filter({ hasText: "清晨" }).count(), 1);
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

test("a gallery reply keeps full writing tools and its text when choosing attachments", async (t) => {
  const { page, button, env, post, body } = await writing(t, true);
  await button("取消").tap();
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  await button("写回复").tap();
  await button("添加图片").waitFor();
  await body.fill("听潮");
  await page.keyboard.press("Control+a");
  await button("加粗").waitFor({ timeout: 2000 });
  await button("加粗").tap();
  await button("撰写方式").tap();
  assert.equal(await button("传图附来源").getAttribute("aria-pressed"), "true");
  await button("常规撰写").tap();
  await button("添加附件").waitFor();
  assert.equal(await body.locator("strong").innerText(), "听潮");
  await button("# 帖内引用").waitFor();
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
