import assert from "node:assert/strict";
import { test } from "node:test";
import { google, png } from "../provider.ts";
import { capture, open } from "./browser.ts";

test("photo captions keep focus and follow their photos across undo, reordering and reload", async (t) => {
  const { page, env } = await open(t, true);
  google(t);
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const captions = page.getByRole("textbox", { name: "图片说明" });
  const source = page.getByRole("textbox", { name: "来源网址" });
  await button("发新帖").tap();
  await page.getByLabel("添加附件", { exact: true }).setInputFiles(
    ["入口.png", "展厅.png"].map((name) => ({
      name,
      mimeType: "image/png",
      buffer: Buffer.from(png),
    })),
  );
  await page.getByRole("button", { name: "发布帖子", disabled: false }).waitFor();
  await captions.first().fill("面向北侧");
  await button("添加来源").first().tap();
  await source.fill("https://photo.example.org/entry");
  await captions.last().tap();
  const input = await page.context().newCDPSession(page);
  await input.send("Input.imeSetComposition", { text: "wu", selectionStart: 2, selectionEnd: 2 });
  assert.equal(await captions.last().inputValue(), "wu");
  await input.send("Input.insertText", { text: "午后" });
  assert.ok(await captions.last().evaluate((field) => field === document.activeElement));
  await button("移除入口.png").tap();
  await captions.last().press("End");
  await page.keyboard.insertText("的光");
  await button("撤销移除").tap();
  await button("调整顺序").tap();
  await button("上移展厅.png").tap();
  await button("完成").tap();
  await captions.last().press("End");
  await page.keyboard.insertText("广场");
  await capture(page, "caption-input");
  await page.keyboard.press("Escape");
  await captions.last().waitFor({ state: "hidden" });
  await page.reload();
  await button("发新帖").tap();
  assert.equal(await captions.first().inputValue(), "午后的光");
  assert.equal(await captions.last().inputValue(), "面向北侧广场");
  assert.equal(await source.inputValue(), "https://photo.example.org/entry");
});
