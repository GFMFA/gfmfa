import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { folder } from "../../src/drive.ts";
import { checksum, google, stored } from "../provider.ts";
import { open } from "./browser.ts";

test("Drive retries a failed File read but reuses a successful read across a reset and rename", async (t) => {
  const { env, page, me } = await open(t, true);
  google(t);
  const file = { name: "会场.txt", mimeType: "text/plain", buffer: Buffer.from("入口") };
  await folder(env, me, { space: "commons", name: file.name });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const picker = page.getByLabel("上传文件", { exact: true });
  const reads = await picker.evaluateHandle((input: HTMLInputElement) => {
    const count = { attempts: 0 };
    input.addEventListener("change", () => {
      const selected = input.files?.[0];
      if (!selected) return;
      const read = selected.arrayBuffer.bind(selected);
      selected.arrayBuffer = async () => {
        if (++count.attempts === 1) throw new Error("读取失败");
        return read();
      };
    });
    return count;
  });
  const requests: { name: string; sha256: string }[] = [];
  await page.route("**/api/begin", (route) => {
    requests.push(route.request().postDataJSON());
    return requests.length === 1 ? route.abort("connectionreset") : route.continue();
  });
  await picker.setInputFiles(file);
  await page.getByText("读取失败").waitFor();
  const retry = page.getByRole("button", { name: "重试上传" });
  await retry.click();
  await page.getByText(/网络连接中断/).waitFor();
  await retry.click();
  await page.getByRole("button", { name: "改名上传" }).click();
  await page.getByRole("button", { name: "预览会场（2）.txt" }).waitFor();
  const [first] = requests;
  assert.equal(first.sha256, checksum(file.buffer));
  assert.deepEqual(requests, [first, first, { ...first, name: "会场（2）.txt" }]);
  assert.equal((await reads.jsonValue()).attempts, 2);
});

// #107: a name conflict must preserve the original and the rest of the batch.
test("a Member can rename just the conflicting File without reselecting it", async (t) => {
  const { env, page, me } = await open(t, true);
  google(t);
  const name = "录音手记.txt";
  await stored(env, me, name, Buffer.from("已存的记录"));
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByLabel("上传文件", { exact: true }).setInputFiles([
    { name, mimeType: "text/plain", buffer: Buffer.from("刚收到的记录") },
    { name: "路线.txt", mimeType: "text/plain", buffer: Buffer.from("渡口") },
  ]);
  await button("预览路线.txt").waitFor();
  await button("改名上传").tap();
  await button("预览录音手记（2）.txt").waitFor();
  await page.reload();
  await button("预览路线.txt").waitFor();
  assert.equal(await page.getByText("上传未完成").count(), 0);
  for (const [file, text] of [
    [name, "已存的记录"],
    ["录音手记（2）.txt", "刚收到的记录"],
  ]) {
    await button(`预览${file}`).tap();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "下载原件" }).tap();
    assert.equal(await readFile(await (await download).path(), "utf8"), text);
    await button("关闭").tap();
  }
});

// #107: the server's proposed suffix can exceed the 240-character File name limit.
test("a Member can choose a shorter name for a conflicting upload with the keyboard", async (t) => {
  const { env, page, me } = await open(t);
  google(t);
  const name = `${"x".repeat(236)}.txt`;
  await stored(env, me, name, Buffer.from("旧稿"));
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from("新稿"),
  });
  const rename = page.getByRole("textbox", { name: "新文件名" });
  await rename.fill("短稿.txt");
  await rename.press("Enter");
  await page.getByRole("button", { name: "预览短稿.txt" }).waitFor();
  assert.equal(await page.getByRole("button", { name: `预览${name}` }).count(), 1);
});

// #107: another upload can claim a name after registration. Leave closing the batch to the Member.
test("a late name conflict explains how to start over without losing another upload", async (t) => {
  const { env, page, me } = await open(t);
  google(t);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const name = "渡口.txt";
  await page.route(
    "**/upload/*",
    async (route) => {
      await stored(env, me, name, Buffer.from("另一份记录"));
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByLabel("上传文件", { exact: true }).setInputFiles([
    { name, mimeType: "text/plain", buffer: Buffer.from("现场记录") },
    { name: "桥西.txt", mimeType: "text/plain", buffer: Buffer.from("桥西") },
  ]);
  await page.getByRole("button", { name: "预览桥西.txt" }).waitFor();
  await page
    .getByRole("alert")
    .filter({ hasText: /关闭批次.*改名.*重新上传/ })
    .waitFor();
  await page.getByRole("button", { name: "关闭批次" }).click();
  const confirm = page.getByRole("dialog");
  await confirm.getByText(name).waitFor();
  assert.doesNotMatch(await confirm.innerText(), /桥西/);
});

// #107: after a reload a renamed transfer still requires the original File under its new name.
test("resuming a renamed upload explains which local File to reselect and checks its contents", async (t) => {
  const { env, page, me } = await open(t);
  google(t, { interrupt: 0 });
  const original = { name: "手记.txt", mimeType: "text/plain", buffer: Buffer.from("north") };
  const renamed = { ...original, name: "手记（2）.txt" };
  await folder(env, me, { space: "commons", name: original.name });
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByLabel("上传文件", { exact: true }).setInputFiles(original);
  await button("改名上传").click();
  await button("重试上传").waitFor();
  await page.reload();
  const picker = page.getByLabel(`重新选择${renamed.name}`);
  await picker.setInputFiles(original);
  await page
    .getByRole("alert")
    .filter({ hasText: /本机.*手记（2）\.txt/ })
    .waitFor();
  await picker.setInputFiles({ ...renamed, buffer: Buffer.from("south") });
  await page.getByText(/文件不匹配/).waitFor();
  await picker.setInputFiles(renamed);
  await button("继续上传").click();
  await button(`预览${renamed.name}`).waitFor();
});

// #107: a Member can see the partial batch while a File is still being sent.
test("the Drive distinguishes waiting Files from a completed upload while a transfer stalls", async (t) => {
  const { env, page } = await open(t);
  google(t);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const hold = Promise.withResolvers<void>();
  await page.route("**/upload/*", async (route) => {
    if (route.request().postDataBuffer()?.toString() === "文件二") await hold.promise;
    await route.continue();
  });
  const file = (word: string) => ({
    name: `场记${word}.txt`,
    buffer: Buffer.from(`文件${word}`),
    mimeType: "text/plain",
  });
  const preview = (name: string) => page.getByRole("button", { name: `预览${name}` });
  try {
    await page
      .getByLabel("上传文件", { exact: true })
      .setInputFiles([file("一"), file("二"), file("三")]);
    await preview("场记一.txt").waitFor();
    await page.getByText("等待上传", { exact: true }).waitFor();
    assert.equal(await page.getByRole("progressbar", { name: "场记三.txt" }).count(), 1);
  } finally {
    hold.resolve();
  }
  await preview("场记三.txt").waitFor();
});

// #107: the inline retry disappears on success. Keep keyboard navigation in the Drive.
test("a completed rename returns keyboard focus to the upload control", async (t) => {
  const { env, page, me } = await open(t);
  google(t);
  const name = "收音.txt";
  await stored(env, me, name, Buffer.from("原件"));
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from("补录"),
  });
  await page.getByRole("button", { name: "改名上传" }).press("Enter");
  await page.getByRole("button", { name: "预览收音（2）.txt" }).waitFor();
  const upload = page.getByRole("button", { name: "上传文件", exact: true });
  assert.ok(await upload.evaluate((control) => document.activeElement === control));
});

// A replayed registration can already have bytes while the batch still waits to send.
test("the Drive shows a registered offset while the next File waits", async (t) => {
  const { env, page } = await open(t);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const hold = Promise.withResolvers<void>();
  const first = { name: "片头.txt", mimeType: "text/plain", buffer: Buffer.from("12345") };
  await page.route("**/api/begin", async (route) => {
    const input = route.request().postDataJSON();
    if (input.name === first.name)
      return route.fulfill({ json: { ...input, offset: 2, complete: false } });
    await hold.promise;
    await route.abort("connectionreset");
  });
  let range: string | undefined;
  await page.route("**/upload/*", (route) => {
    range = route.request().headers()["content-range"];
    return route.abort("connectionreset");
  });
  try {
    await page
      .getByLabel("上传文件", { exact: true })
      .setInputFiles([first, { ...first, name: "片尾.txt" }]);
    await page
      .getByRole("progressbar", { name: first.name })
      .and(page.locator('[value="2"]'))
      .waitFor();
    assert.equal(await page.getByText("等待上传", { exact: true }).count(), 2);
  } finally {
    hold.resolve();
  }
  await page.getByRole("button", { name: "重试上传" }).nth(1).waitFor();
  assert.equal(range, "bytes 2-4/5");
});
