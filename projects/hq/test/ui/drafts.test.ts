import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { folder } from "../../src/drive.ts";
import worker from "../../src/index.ts";
import { lock, publish } from "../../src/posts.ts";
import { createSpace, membership } from "../../src/spaces.ts";
import { trash } from "../../src/trash.ts";
import { opening } from "../post-data.ts";
import { checksum, google, png } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, open, session, visit } from "./browser.ts";

test("attachment retries register the same bytes without rereading the selected file", async (t) => {
  const { page, env } = await open(t, true);
  google(t, { interrupt: 0 });
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("发新帖").click();
  const picker = page.getByLabel("添加附件", { exact: true });
  const reads = await picker.evaluateHandle((input: HTMLInputElement) => {
    const count = { full: 0 };
    input.addEventListener("change", () => {
      const selected = input.files?.[0];
      if (!selected) return;
      const read = selected.arrayBuffer.bind(selected);
      selected.arrayBuffer = () => {
        count.full++;
        return read();
      };
    });
    return count;
  });
  await page.route("**/api/begin", (route) => route.abort("connectionreset"), { times: 1 });
  const file = { name: "说明.txt", mimeType: "text/plain", buffer: Buffer.alloc(128) };
  const first = page.waitForRequest("**/api/begin");
  await picker.setInputFiles(file);
  const request = (await first).postDataJSON();
  assert.equal(request.sha256, checksum(file.buffer));
  const retry = button("重试上传");
  const second = page.waitForRequest("**/api/begin");
  const interrupted = page.waitForResponse("**/upload/*");
  await retry.click();
  assert.deepEqual((await second).postDataJSON(), request);
  assert.equal((await interrupted).status(), 503);
  const resumed = page.waitForResponse("**/api/resume");
  await retry.click();
  const response = await resumed;
  assert.ok(response.ok());
  assert.deepEqual(response.request().postDataJSON(), request);
  await page.getByRole("progressbar", { name: file.name }).waitFor({ state: "detached" });
  assert.equal((await reads.jsonValue()).full, 1);
});

// #107, local drafts and stories 31 and 42. Delay the actual final upload response.
test("a late photo upload cannot overwrite writing in a reopened reply", async (t) => {
  const { page, env, me: writer } = await open(t);
  const post = await publish(env, writer, opening("选照片"));
  google(t);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const body = page.getByRole("textbox", { name: "正文", exact: true });
  const photo = { name: "布展.png", mimeType: "image/png", buffer: Buffer.from(png) };
  const held = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route(
    "**/upload/*",
    async (route) => {
      const request = route.request();
      const response = await worker.fetch(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: new Uint8Array(request.postDataBuffer() ?? []),
        }),
        env,
      );
      held.resolve();
      await deliver.promise;
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    },
    { times: 1 },
  );
  try {
    await button("写回复").click();
    await body.fill("先选甲图");
    await page.getByLabel("添加附件", { exact: true }).setInputFiles(photo);
    await held.promise;
    await button("取消").click();
    await button("写回复").click();
    await body.fill("改用乙图");
    await page.getByLabel("图片说明").fill("入口向北");
    await button("取消").click();
    const late = page.waitForResponse("**/upload/*");
    deliver.resolve();
    await (await late).finished();
    await page.clock.fastForward(1000);
    await page.reload();
    await button("写回复").click();
    await body.waitFor();
    await capture(page, "reopened-upload");
    assert.equal(await body.innerText(), "改用乙图");
    assert.equal(await page.getByLabel("图片说明").inputValue(), "入口向北");
    const picker = page.getByLabel("重新选择布展.png");
    const changed = Buffer.from(photo.buffer);
    changed[changed.length - 1] ^= 1;
    await picker.setInputFiles({ ...photo, buffer: changed });
    await page.getByText(/文件不匹配/).waitFor();
    await picker.setInputFiles(photo);
    await button("发送回复").click();
    const reply = page.getByRole("article").filter({ hasText: "改用乙图" });
    await reply.getByText("入口向北", { exact: true }).waitFor();
  } finally {
    deliver.resolve();
  }
});

// #107 stories 31 and 35, ADR 0013 and 0019. Offline, a Drive link cannot be verified.
test("a locked reply copies the author's writing offline without stale Drive details", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const post = await publish(env, orgAdmin, opening("工作照"));
  const source = await createSpace(env, orgAdmin, { name: "内部校对", private: true });
  const change = { ...source, member: (await home(env, writer)).me.id };
  await membership(env, orgAdmin, { ...change, add: true });
  await folder(env, orgAdmin, { space: source.id, name: "未公开的样片" });
  google(t);
  await session(page, env.ORIGIN, writer);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").tap();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("先看这一组");
  await button("插入网盘链接").tap();
  await page.getByLabel("所在空间").selectOption({ value: source.id });
  await button("插入未公开的样片").tap();
  await page.getByLabel("添加附件", { exact: true }).setInputFiles({
    name: "门口.png",
    mimeType: "image/png",
    buffer: Buffer.from(png),
  });
  await page.getByLabel("图片说明").fill("取景向北");
  await button("添加来源").tap();
  await page.getByLabel("来源网址").fill("https://photo.example.org/2");
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await lock(env, orgAdmin, { id: post.post, locked: true });
  await page.clock.fastForward(30000);
  await button("复制草稿").waitFor();
  await page.getByText("未公开的样片", { exact: true }).waitFor();
  await page.context().setOffline(true);
  await membership(env, orgAdmin, { ...change, add: false });
  await button("复制草稿").tap();
  await button("已复制").waitFor();
  await capture(page, "frozen-offline");
  assert.deepEqual((await page.evaluate(() => navigator.clipboard.readText())).split(/\r?\n/), [
    "先看这一组",
    "此内容不可用",
    "门口.png",
    "取景向北",
    "https://photo.example.org/2",
  ]);
});

// #107, ADR 0019. Losing the destination takes precedence over retaining a frozen draft.
test("copying an archived draft stops if the writer just lost the destination Space", async (t) => {
  const setup = await visit(t);
  const { page, env, messages, browser } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const privateSpace = await createSpace(env, orgAdmin, { name: "布展准备", private: true });
  const member = (await home(env, writer)).me.id;
  await membership(env, orgAdmin, { ...privateSpace, member, add: true });
  await folder(env, orgAdmin, { space: "commons", name: "公共图纸" });
  const manager = await browser.newPage({ ignoreHTTPSErrors: true, locale: "zh-CN" });
  const manage = (name: string) => manager.getByRole("button", { name, exact: true });
  const url = `${env.ORIGIN}/s/${privateSpace.id}`;
  await session(manager, env.ORIGIN, orgAdmin);
  await manager.goto(url);
  await manage("管理").click();
  await session(page, env.ORIGIN, writer);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(url);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("发新帖").click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("仅供布展组核对");
  await button("插入网盘链接").click();
  await page.getByLabel("所在空间").selectOption({ value: "commons" });
  await button("插入公共图纸").click();
  await manage("归档空间").click();
  await manage("确认归档").click();
  await manage("取消归档").waitFor();
  await page.clock.fastForward(30000);
  await button("复制草稿").waitFor();
  await page.evaluate(() => navigator.clipboard.writeText("原来的内容"));
  await manage("将李澄移出空间").click();
  await manage("确认移出").click();
  await manage("将李澄移出空间").waitFor({ state: "detached" });
  await button("复制草稿").click();
  const unavailable = page.getByText("此内容不可用", { exact: true });
  await unavailable.or(button("已复制")).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "原来的内容");
  await unavailable.waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
});

// #107 and ADR 0017. A locked Post can be removed even when its Space stays readable.
test("copying a locked reply stops if the Post was just removed", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const post = await publish(env, orgAdmin, opening("灯光试拍"));
  await session(page, env.ORIGIN, writer);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("先保留北门这张");
  await lock(env, orgAdmin, { id: post.post, locked: true });
  await page.clock.fastForward(30000);
  await button("复制草稿").waitFor();
  await page.evaluate(() => navigator.clipboard.writeText("原来的内容"));
  await trash(env, orgAdmin, { kind: "post", id: post.post });
  await button("复制草稿").click();
  const unavailable = page.getByText("此内容不可用", { exact: true });
  await unavailable.or(button("已复制")).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "原来的内容");
  await unavailable.waitFor();
  assert.equal(await page.getByRole("textbox", { name: "正文" }).count(), 0);
});

// #107. A periodic check should not silently cancel an explicit copy.
test("a foreground check does not interrupt copying an unchanged draft", async (t) => {
  const { page, env, me } = await open(t);
  const { post } = await publish(env, me, opening("外采手记"));
  await folder(env, me, { space: "commons", name: "现场录音" });
  await page
    .context()
    .grantPermissions(["clipboard-write", "clipboard-read"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("先听第二段");
  await button("插入网盘链接").click();
  await button("插入现场录音").click();
  await page.getByText("现场录音", { exact: true }).waitFor();
  await lock(env, me, { id: post, locked: true });
  const checked = page.waitForResponse("**/api/links");
  await page.clock.fastForward(30000);
  await (await checked).finished();
  await button("复制草稿").waitFor();
  const started = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route(
    "**/api/links",
    async (route) => {
      started.resolve();
      await deliver.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await button("复制草稿").click();
    await started.promise;
    const refresh = page.waitForResponse("**/api/links");
    await page.clock.fastForward(30000);
    await (await refresh).finished();
  } finally {
    deliver.resolve();
  }
  await button("已复制").waitFor({ timeout: 3000 });
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(text, /先听第二段/);
  assert.match(text, /现场录音/);
});

// #107 and ADR 0019. Use the actual deployment fence and its public 503 response.
test("a paused service leaves the Member's own locked draft copyable", async (t) => {
  const { env, page, me } = await open(t);
  const { post } = await publish(env, me, opening("录音整理"));
  await page
    .context()
    .grantPermissions(["clipboard-write", "clipboard-read"], { origin: env.ORIGIN });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await page.getByRole("button", { name: "写回复" }).click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("先把风声留着");
  await lock(env, me, { id: post, locked: true });
  await page.clock.fastForward(30000);
  const copy = page.getByRole("button", { name: "复制草稿" });
  await copy.waitFor();
  env.MAINTENANCE = "closed";
  await copy.click();
  await page.getByRole("button", { name: "已复制" }).waitFor({ timeout: 3000 });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "先把风声留着");
});
