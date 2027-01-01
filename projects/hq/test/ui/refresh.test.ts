import assert from "node:assert/strict";
import { test } from "node:test";
import { editProfile } from "../../src/directory.ts";
import { folder } from "../../src/drive.ts";
import worker from "../../src/index.ts";
import { lock, publish } from "../../src/posts.ts";
import { erase, restore, trash, trashItem } from "../../src/trash.ts";
import { opening } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { session, visit } from "./browser.ts";

test("profile refresh survives a lost response and skips repeat Post downloads", async (t) => {
  const setup = await visit(t, true);
  const { env, messages, page } = setup;
  const reader = await bootstrap(env, messages);
  const author = await colleague(setup, reader);
  const { post } = await publish(env, author, opening("排练日程"));
  await session(page, env.ORIGIN, reader);
  await page.clock.install();
  const acknowledged = page.waitForResponse("**/api/acknowledge");
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await (await acknowledged).finished();
  const poll = async () => {
    const response = page.waitForResponse("**/api/changes");
    await page.clock.fastForward(30000);
    return (await response).json();
  };
  const rename = (displayName: string, profileVersion: number) =>
    editProfile(env, author, { displayName, profileVersion, bio: "", contacts: "" });

  await rename("排练负责人", 1);
  assert.ok((await poll()).reading);
  const first = page.getByText("排练负责人", { exact: true }).first();
  await first.waitFor();
  assert.equal((await poll()).reading, undefined);

  await rename("周末负责人", 2);
  await page.route("**/api/changes", (route) => route.abort(), { times: 1 });
  const dropped = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/api/changes"),
  );
  await page.clock.fastForward(30000);
  await dropped;
  assert.ok(await first.isVisible());
  assert.ok((await poll()).reading);
  await page.getByText("周末负责人", { exact: true }).first().waitFor();
  assert.equal((await poll()).reading, undefined);

  // An older Worker rejects the optional field on rollback.
  await rename("新负责人", 3);
  const attempts: boolean[] = [];
  await page.route("**/api/changes", (route) => {
    const hasProfiles = "profiles" in route.request().postDataJSON();
    attempts.push(hasProfiles);
    if (hasProfiles)
      return route.fulfill({ status: 400, json: { error: "请检查填写的内容后重试。" } });
    return route.continue();
  });
  await page.clock.fastForward(30000);
  await page.getByText("新负责人", { exact: true }).first().waitFor();
  assert.deepEqual(attempts, [true, false]);
});

// #107. A failed view change cannot bring back text removed on the last refresh.
test("an offline reorder keeps the remaining discussion without a removed reply", async (t) => {
  const setup = await visit(t, true);
  const { env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const peer = await colleague(setup, owner);
  const { post } = await publish(env, owner, opening("路线确认"));
  const removed = await publish(env, peer, { ...opening("不再使用的地址"), post });
  await publish(env, owner, { ...opening("周六照常"), post });
  await session(page, env.ORIGIN, owner);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const old = page.getByText("不再使用的地址", { exact: true });
  await old.waitFor();
  await erase(env, peer, { kind: "entry", id: removed.entry, fromTrash: false, confirm: true });
  await page.clock.fastForward(30000);
  await old.waitFor({ state: "hidden" });
  await page.context().setOffline(true);
  try {
    await page.getByRole("button", { name: "视图内排列" }).tap();
    await page.getByRole("button", { name: "最新在前" }).tap();
    await page.getByRole("alert").filter({ hasText: /网络/ }).waitFor();
    assert.equal(await old.count(), 0);
    assert.ok(await page.getByText("周六照常", { exact: true }).isVisible());
  } finally {
    await page.context().setOffline(false);
  }
});

// Preserve the Worker's actual response while another Member acts.
async function pendingRead(
  { page, env }: Awaited<ReturnType<typeof visit>>,
  name: "changes" | "readPost",
) {
  const held = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route(
    `**/api/${name}`,
    async (route) => {
      const req = route.request();
      const response = await worker.fetch(
        new Request(req.url(), {
          method: req.method(),
          headers: await req.allHeaders(),
          body: req.postData(),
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
  return { held, deliver };
}

// #107. Deliver real foreground reads in reverse order after the author removes a Post.
test("a late foreground response cannot reopen a removed Post", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const peer = await colleague(setup, owner);
  const { post } = await publish(env, peer, opening("名单还在核对"));
  await session(page, env.ORIGIN, owner);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const body = page.getByText("名单还在核对", { exact: true });
  await body.waitFor();
  const { held, deliver } = await pendingRead(setup, "changes");
  const denied = page.getByRole("heading", { name: "此内容不可用" });
  try {
    await page.clock.fastForward(30000);
    await held.promise;
    await trash(env, peer, { kind: "post", id: post });
    await page.clock.fastForward(30000);
    await denied.waitFor();
    const release = page.waitForResponse("**/api/changes");
    deliver.resolve();
    await (await release).finished();
    await page.clock.runFor(100);
    assert.equal(await body.count(), 0);
    assert.ok(await denied.isVisible());
  } finally {
    deliver.resolve();
  }
});

// #107. Honor a later erasure and finish the requested sort for the other replies.
test("a reader gets the new order after a reply is erased during sorting", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const peer = await colleague(setup, owner);
  const { post } = await publish(env, owner, opening("出发之前"));
  await publish(env, peer, { ...opening("带上录音笔"), post });
  const removed = await publish(env, peer, { ...opening("在南门见"), post });
  await publish(env, owner, { ...opening("改在西门"), post });
  await session(page, env.ORIGIN, owner);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const old = page.getByText("在南门见", { exact: true });
  await old.waitFor();
  const { held, deliver } = await pendingRead(setup, "readPost");
  try {
    await page.getByRole("button", { name: "视图内排列" }).click();
    await page.getByRole("button", { name: "最新在前" }).click();
    await held.promise;
    await erase(env, peer, { kind: "entry", id: removed.entry, fromTrash: false, confirm: true });
    await page.clock.fastForward(30000);
    await old.waitFor({ state: "hidden" });
    const release = page.waitForResponse("**/api/readPost");
    deliver.resolve();
    await (await release).finished();
    await page.clock.runFor(100);
    const replies = page.getByRole("article").filter({ hasText: /带上录音笔|改在西门/ });
    await replies.first().getByText("改在西门", { exact: true }).waitFor();
    const text = await page.getByRole("main").innerText();
    assert.doesNotMatch(text, /在南门见/);
    assert.match(text, /改在西门[\s\S]*带上录音笔/);
  } finally {
    deliver.resolve();
  }
});

// #107. Reply #2 is outside a 30-reply page around #35.
test("an open reply preview forgets the removed name of an off-page Drive link", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const peer = await colleague(setup, owner);
  const location = await folder(env, peer, { name: "早班录音", space: "commons" });
  const { post } = await publish(env, owner, opening("声音档案"));
  const source = await publish(env, peer, {
    ...opening(""),
    post,
    blocks: [
      {
        type: "reference",
        schemaVersion: 1,
        id: crypto.randomUUID(),
        data: { kind: "folder", target: location.id },
      },
    ],
  });
  for (let i = 3; i < 35; i++) await publish(env, owner, { ...opening(`录音 ${i}`), post });
  const last = await publish(env, owner, { ...opening("收到了"), post, replyTo: source.entry });
  await session(page, env.ORIGIN, owner);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}&target=${last.entry}`);
  const preview = page.getByRole("button", { name: "查看回复对象 #2" });
  await preview.click();
  const name = page.getByText("早班录音", { exact: true });
  await name.waitFor();
  const receipt = await trashItem(env, peer, { id: location.id, version: 1 });
  await page.clock.fastForward(30000);
  await page.getByText("此内容不可用", { exact: true }).waitFor({ timeout: 3000 });
  assert.equal(await name.count(), 0);
  await page.getByRole("button", { name: "跳到 #2", exact: true }).waitFor();
  await restore(env, peer, { id: location.id, ...receipt });
  await page.clock.fastForward(30000);
  await name.waitFor({ timeout: 3000 });
});

// #107. A pending sort has a different lifetime from the foreground read.
test("changing order cannot reopen a Post withdrawn during the request", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const peer = await colleague(setup, owner);
  const { post } = await publish(env, peer, opening("名单还在核对"));
  await session(page, env.ORIGIN, owner);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const body = page.getByText("名单还在核对", { exact: true });
  await body.waitFor();
  const { held, deliver } = await pendingRead(setup, "readPost");
  const denied = page.getByRole("heading", { name: "此内容不可用" });
  try {
    await page.getByRole("button", { name: "视图内排列" }).click();
    await page.getByRole("button", { name: "最新在前" }).click();
    await held.promise;
    await trash(env, peer, { kind: "post", id: post });
    await page.clock.fastForward(30000);
    await denied.waitFor();
    const release = page.waitForResponse("**/api/readPost");
    deliver.resolve();
    await (await release).finished();
    await page.clock.runFor(100);
    assert.equal(await body.count(), 0);
    assert.ok(await denied.isVisible());
  } finally {
    deliver.resolve();
  }
});

// #107. A lock need not change the text of the replies being sorted.
test("a pending sort does not undo a lock already shown to the reader", async (t) => {
  const setup = await visit(t);
  const { env, messages, page } = setup;
  const owner = await bootstrap(env, messages);
  const { post } = await publish(env, owner, opening("布展决定"));
  await publish(env, owner, { ...opening("周六"), post });
  await publish(env, owner, { ...opening("改到周日"), post });
  await session(page, env.ORIGIN, owner);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await page.getByText("周六", { exact: true }).waitFor();
  const { held, deliver } = await pendingRead(setup, "readPost");
  try {
    await page.getByRole("button", { name: "视图内排列" }).click();
    await page.getByRole("button", { name: "最新在前" }).click();
    await held.promise;
    await lock(env, owner, { id: post, locked: true });
    await page.clock.fastForward(30000);
    const note = page.getByText(/帖子已锁定/);
    await note.waitFor();
    deliver.resolve();
    const replies = page.getByRole("article").filter({ hasText: /周六|改到周日/ });
    await replies.first().getByText("改到周日", { exact: true }).waitFor();
    await page.clock.runFor(100);
    assert.ok(await note.isVisible());
    assert.equal(await page.getByRole("button", { name: "写回复" }).count(), 0);
  } finally {
    deliver.resolve();
  }
});
