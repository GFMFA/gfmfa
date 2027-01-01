import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Page } from "playwright";
import worker from "../../src/index.ts";
import { publish } from "../../src/posts.ts";
import { createSpace } from "../../src/spaces.ts";
import { attachmentBlock, opening } from "../post-data.ts";
import { google, png, sendUpload } from "../provider.ts";
import { colleague } from "../site.ts";
import { capture, open, visit } from "./browser.ts";

// #107: a failed attempt to open a cold composer must not strand the Member.
test("an offline cold composer keeps its escape path and the last saved draft", async (t) => {
  const { page, env } = await open(t, true);
  await page.goto(env.ORIGIN);
  const create = page.getByRole("button", { name: "发新帖", exact: true });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await create.tap();
  await editor.fill("还缺片尾署名。");
  await page.keyboard.press("Escape");
  // Disable the network cache across documents, keeping the Member's saved draft.
  await page.route("**/*", (route) => route.continue());
  await page.reload();
  await create.waitFor();
  await page.context().setOffline(true);
  try {
    await create.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "发新帖" });
    await dialog.getByRole("alert").waitFor({ timeout: 3200 });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await create.evaluate((el) => el === document.activeElement));
  } finally {
    await page.context().setOffline(false);
  }
  await page.reload();
  await create.tap();
  await editor.waitFor();
  assert.equal(await editor.innerText(), "还缺片尾署名。");
});

// Cold document navigation hydrates the initial Space/Post from HTML without a CSR POST waterfall.
test("a cold document hydrates the initial Post without redundant API POSTs", async (t) => {
  const { page, env, me: owner } = await open(t);
  const heading = await publish(env, owner, { ...opening("先看这段"), title: "首屏直出" });
  const apis: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/")) apis.push(new URL(req.url()).pathname);
  });
  await page.goto(`${env.ORIGIN}/?post=${heading.post}`);
  await page.getByRole("heading", { name: "首屏直出" }).waitFor();
  assert.deepEqual(
    apis.filter((p) => p === "/api/home" || p === "/api/unread" || p === "/api/readPost"),
    [],
  );
});

// #107. Only a cold list needs placeholder geometry.
test("the slow list indicates a cold load and retains its rows on reordering", async (t) => {
  const { page, env, me: orgAdmin } = await open(t);
  const room = await createSpace(env, orgAdmin, { name: "外景组", private: true });
  const { post } = await publish(env, orgAdmin, { ...opening("集合地点"), space: room.id });
  await publish(env, orgAdmin, { ...opening("桥头见"), space: room.id, post });
  await page.goto(env.ORIGIN);
  const spaceLink = page.getByRole("link", { name: "外景组" });
  await spaceLink.waitFor();
  await page.clock.install();
  let unblock = Promise.withResolvers<void>();
  let started = Promise.withResolvers<void>();
  await page.route("**/api/posts", async (route) => {
    started.resolve();
    await unblock.promise;
    await route.continue();
  });
  const loader = page.getByRole("status", { name: "正在加载列表" });
  const row = page.getByRole("link", { name: /集合地点/ });
  await spaceLink.click();
  try {
    await started.promise;
    await loader.waitFor();
  } finally {
    unblock.resolve();
  }
  await row.getByText(/最后回复/).waitFor();
  unblock = Promise.withResolvers<void>();
  started = Promise.withResolvers<void>();
  try {
    await page.getByRole("button", { name: "帖子排列" }).click();
    await page.getByRole("button", { name: "最新发布" }).click();
    await started.promise;
    await page.clock.fastForward(500);
    assert.ok(await row.isVisible());
    assert.match(await row.innerText(), /最后回复/);
    assert.equal(await loader.count(), 0);
  } finally {
    unblock.resolve();
  }
  await row.getByText(/最后回复/).waitFor({ state: "hidden" });
  assert.ok(await row.isVisible());
});

// #107 stories 55 and 57. https://playwright.dev/docs/api/class-route#route-abort
test("an interrupted application load offers a way back to the original Post", async (t) => {
  const { env, page, me } = await open(t, true);
  const { post } = await publish(env, me, opening("南岸集合点"));
  await page.route("**/*", (route) =>
    route.request().resourceType() === "script" ? route.abort("connectionreset") : route.continue(),
  );
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const retry = page.getByRole("link", { name: "重新加载" });
  await retry.waitFor();
  await page.unroute("**/*");
  await retry.tap();
  await page.getByRole("article").getByText("南岸集合点").waitFor();
});

async function startFilter(t: TestContext, replies: string[]) {
  const { page, env, me } = await open(t);
  const { post } = await publish(env, me, opening("照片"));
  for (const text of replies) await publish(env, me, { ...opening(text), post });
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  const filter = page.getByRole("searchbox", { name: "筛选本帖回复" });
  await filter.focus();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const sent: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/readPost") && req.postDataJSON().view === "table")
      sent.push(req.postDataJSON().filter);
  });
  return { page, filter, sent };
}

test("rapid Table filtering sends only the finished query and keeps the input current", async (t) => {
  const { page, filter, sent } = await startFilter(t, ["photography.jpg", "photography.png"]);
  await filter.pressSequentially("photography.jpg");
  assert.equal(await filter.inputValue(), "photography.jpg");
  await page.getByRole("status").filter({ hasText: "正在更新" }).waitFor();
  await page.clock.runFor(500);
  await page.getByText("1 条回复", { exact: true }).waitFor();
  assert.deepEqual(sent, ["photography.jpg"]);
  await filter.fill("");
  await page.getByText("photography.png", { exact: true }).waitFor();
  assert.deepEqual(sent, ["photography.jpg", ""]);
});

test("Table filtering waits for the committed characters during Chinese input", async (t) => {
  const { page, filter, sent } = await startFilter(t, ["早市"]);
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "zaoshi", selectionStart: 6, selectionEnd: 6 });
  await page.clock.runFor(1000);
  assert.equal(await filter.inputValue(), "zaoshi");
  await ime.send("Input.insertText", { text: "早市" });
  await page.clock.runFor(500);
  await page.getByText("1 条回复", { exact: true }).waitFor();
  assert.deepEqual(sent, ["早市"]);
});

test("reloading the Table restores the last filter without submitting unfinished IME text", async (t) => {
  const { page, filter, sent } = await startFilter(t, ["winter.jpg", "summer.jpg"]);
  await filter.fill("winter");
  await page.getByText("1 条回复", { exact: true }).waitFor();
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "zao", selectionStart: 3, selectionEnd: 3 });
  await page.clock.runFor(500);
  assert.equal(await filter.inputValue(), "winterzao");
  await page.reload();
  await filter.waitFor();
  assert.equal(await filter.inputValue(), "winter");
  await page.getByText("1 条回复", { exact: true }).waitFor();
  assert.deepEqual(sent, ["winter", "winter"]);
});

test("a late Table response cannot replace the rows while a new filter is pending", async (t) => {
  const { page, filter, sent } = await startFilter(t, ["winter.jpg", "summer.jpg"]);
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/readPost",
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    const first = page.waitForRequest("**/api/readPost");
    await filter.fill("summer");
    await first;
    await filter.pressSequentially("s");
    const late = page.waitForResponse("**/api/readPost");
    release.resolve();
    await (await late).finished();
    await page.clock.runFor(50);
    assert.equal(await page.getByText("winter.jpg", { exact: true }).count(), 1);
    await page.clock.runFor(500);
    await page.getByText(/没有匹配的回复/).waitFor();
    assert.deepEqual(sent, ["summer", "summers"]);
  } finally {
    release.resolve();
  }
});

test("leaving a Table cancels the pending read but Back still restores the latest filter", async (t) => {
  const { page, filter, sent } = await startFilter(t, ["winter.jpg", "summer.jpg"]);
  await filter.pressSequentially("winter");
  await page.getByRole("button", { name: "讨论", exact: true }).click();
  await page.clock.runFor(500);
  await page.getByRole("article").getByText("summer.jpg").waitFor();
  assert.deepEqual(sent, []);
  await page.goBack();
  await page.getByText("1 条回复", { exact: true }).waitFor();
  assert.equal(await filter.inputValue(), "winter");
  assert.deepEqual(sent, ["winter"]);
  assert.doesNotMatch(page.url(), /winter/);
});

// #107 stories 33 and 57. Only one of two replies mentions the market.
test("a pending Table filter never labels the previous count as matches", async (t) => {
  const { env, page, me: member } = await open(t, true);
  const { post } = await publish(env, member, opening("周六去哪里？"));
  for (const text of ["早市", "码头"]) await publish(env, member, { ...opening(text), post });
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  const results = page.getByRole("table", { name: "本帖回复" });
  await results.getByText("码头").waitFor();
  const filter = page.getByRole("searchbox", { name: "筛选本帖回复" });
  const held = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  await page.route("**/api/readPost", async (route) => {
    held.resolve();
    await deliver.promise;
    await route.continue();
  });
  try {
    await filter.fill("早市");
    await held.promise;
    assert.equal(await page.getByText("2 条回复", { exact: true }).count(), 0);
    await page
      .getByRole("status")
      .filter({ hasText: /正在更新/ })
      .waitFor();
  } finally {
    deliver.resolve();
  }
  await page.getByText("1 条回复", { exact: true }).waitFor();
  assert.ok(await filter.evaluate((el) => document.activeElement === el));
  assert.equal(await results.getByText("码头").count(), 0);
  await results.getByText("早市").waitFor();
});

// #107. Failure after a previous empty search must not claim there are no matches.
test("a failed Table filter keeps its input without reporting an empty result", async (t) => {
  const { env, page, me: member } = await open(t, true);
  const { post } = await publish(env, member, opening("想去哪儿？"));
  await publish(env, member, { ...opening("早市"), post });
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  const filter = page.getByRole("searchbox", { name: "筛选本帖回复" });
  const empty = page.getByText(/没有匹配的回复/);
  await filter.fill("书店");
  await empty.waitFor();
  await page.context().setOffline(true);
  try {
    await filter.fill("早市");
    await page.getByRole("alert").filter({ hasText: /网络/ }).waitFor();
    assert.equal(await page.getByText(/正在更新|没有匹配的回复/).count(), 0);
    assert.equal(await filter.inputValue(), "早市");
  } finally {
    await page.context().setOffline(false);
  }
  const retry = page.getByRole("button", { name: "重试" });
  const resume = Promise.withResolvers<void>();
  await page.route("**/api/readPost", async (route) => {
    await resume.promise;
    await route.continue();
  });
  try {
    await retry.click();
    await page.getByText(/正在更新/).waitFor({ timeout: 2000 });
    assert.equal(await retry.count(), 0);
  } finally {
    resume.resolve();
  }
  await page.getByText("1 条回复", { exact: true }).waitFor();
  await page.getByRole("table").getByText("早市").waitFor();
});

// Delay only the requested delivery. Every response comes from the real application.
async function hold(page: Page, resource: "scripts" | "readPost" | "drive") {
  const gate = Promise.withResolvers<void>();
  const scripts = resource === "scripts";
  await page.route(scripts ? "**/*" : `**/api/${resource}`, async (route) => {
    if (!scripts || route.request().resourceType() === "script") await gate.promise;
    await route.fallback();
  });
  return gate.resolve;
}

// #107. Hold the real application scripts, leaving the HTML and CSS available.
test("a slow application start gives feedback before offering a reload", async (t) => {
  const { env, page } = await visit(t, true);
  const releaseScripts = await hold(page, "scripts");
  const waiting = page.getByRole("status", { name: "正在打开页面" });
  try {
    await page.goto(env.ORIGIN, { waitUntil: "commit" });
    await waiting.waitFor({ timeout: 1800 });
    assert.equal(await page.getByRole("link", { name: "重新加载" }).count(), 0);
    await capture(page, "opening-screen");
  } finally {
    releaseScripts();
  }
  await page.getByRole("textbox", { name: "邮箱" }).waitFor();
  assert.equal(await waiting.count(), 0);
});

// #107. One click starts one wait, even if page code and records arrive separately.
test("the Drive placeholder stays visible until the first listing arrives", async (t) => {
  const { page, env } = await open(t);
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 10000);
  await page.goto(env.ORIGIN);
  await page.getByText(/还没有帖子/).waitFor();
  const releaseScripts = await hold(page, "scripts");
  const releaseListing = await hold(page, "drive");
  const pending = page.getByRole("status", { name: /正在加载/ });
  try {
    const started = page.waitForRequest(
      (request) => request.resourceType() === "script" || request.url().endsWith("/api/drive"),
    );
    const requested = page.waitForRequest("**/api/drive");
    await page.getByRole("button", { name: "网盘", exact: true }).click();
    await started;
    await page.clock.runFor(180);
    assert.equal(await pending.count(), 1);
    releaseScripts();
    await requested;
    assert.equal(await pending.count(), 1);
  } finally {
    releaseScripts();
    releaseListing();
    await page.clock.resume();
  }
  await page.getByRole("button", { name: "上传文件" }).waitFor();
  assert.equal(await pending.count(), 0);
});

// #107. Once startup is visible, a slow chunk or hydrated read must not return to a blank page.
test("a slow startup hands off to the pending Post without a second blank interval", async (t) => {
  const { page, env, me: author } = await open(t);
  const { post } = await publish(env, author, opening("渡口拍摄清单"));
  const releaseReader = Promise.withResolvers<void>();
  const readerRequested = Promise.withResolvers<void>();
  await page.route("**/assets/Reader-*.js", async (route) => {
    readerRequested.resolve();
    await releaseReader.promise;
    await route.continue();
  });
  const releaseScripts = await hold(page, "scripts");
  try {
    await page.goto(`${env.ORIGIN}/?post=${post}`, { waitUntil: "commit" });
    await page.getByRole("status", { name: "正在打开页面" }).waitFor({ timeout: 1800 });
    releaseScripts();
    await readerRequested.promise;
    assert.equal(await page.getByRole("status", { name: "正在打开页面" }).count(), 1);
  } finally {
    releaseScripts();
    releaseReader.resolve();
  }
  await page.getByRole("article").getByText("渡口拍摄清单").waitFor();
});

// #107. Two columns of photo tiles take more space than a phone's compact file rows.
test("the pending Drive follows a phone user's switch between list and grid", async (t) => {
  const { page, env } = await open(t, true);
  const release = await hold(page, "drive");
  await page.goto(env.ORIGIN);
  const pending = page.getByRole("status", { name: "正在加载列表" });
  try {
    await page.getByRole("button", { name: "网盘", exact: true }).tap();
    await page.getByRole("button", { name: "列表", exact: true }).waitFor();
    await pending.waitFor();
    const list = await pending.boundingBox();
    await page.getByRole("button", { name: "网格", exact: true }).tap();
    const grid = await pending.boundingBox();
    assert.ok(grid && list && grid.height > list.height);
    await capture(page, "pending-drive-grid");
    await page.getByRole("button", { name: "列表", exact: true }).tap();
    assert.equal((await pending.boundingBox())?.height, list.height);
  } finally {
    release();
  }
  await page.getByRole("button", { name: "上传文件" }).waitFor();
  assert.equal(await pending.count(), 0);
});

// Reloading a filtered Table view must discard unused default SSR hydration and carry X-HQ-Scope.
test("reloading a filtered Table view discards default SSR hydration", async (t) => {
  const { page, env, me: owner } = await open(t);
  const { post } = await publish(env, owner, { ...opening("过滤基线"), title: "表格重载" });
  await publish(env, owner, { ...opening("包含暗号苹果"), post });
  await publish(env, owner, { ...opening("另一条香蕉"), post });
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  const filterBox = page.getByRole("searchbox", { name: "筛选本帖回复" });
  await filterBox.waitFor();
  await filterBox.fill("苹果");
  await page.getByText("1 条回复", { exact: true }).waitFor();
  await page.getByText("包含暗号苹果").waitFor();
  assert.equal(await page.getByText("另一条香蕉").count(), 0);

  // Reload with the persisted Table filter; verify startup hands off to the Post placeholder
  // without a blank interval and the first unhydrated readPost sends X-HQ-Scope.
  const scopes: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/readPost")) scopes.push(req.headers()["x-hq-scope"] ?? "");
  });
  const releaseScripts = await hold(page, "scripts");
  const releaseRead = await hold(page, "readPost");
  try {
    await page.reload({ waitUntil: "commit" });
    await page.getByRole("status", { name: "正在打开页面" }).waitFor({ timeout: 1800 });
    releaseScripts();
    await page.getByRole("status", { name: "正在加载帖子" }).waitFor({ timeout: 2500 });
  } finally {
    releaseScripts();
    releaseRead();
  }
  await page.getByText("1 条回复", { exact: true }).waitFor();
  await page.getByText("包含暗号苹果").waitFor();
  assert.equal(await page.getByText("另一条香蕉").count(), 0);
  assert.ok(scopes[0] && scopes[0].length > 0, "First unhydrated readPost must send X-HQ-Scope");

  // Publish AFTER reload so default SSR HTML from reload definitely did not contain 新增柑橘;
  // clearing the filter must fetch live rows rather than replaying stale SSR hydration.
  await publish(env, owner, { ...opening("新增柑橘"), post });
  await page.getByRole("searchbox", { name: "筛选本帖回复" }).fill("");
  await page.getByText("新增柑橘").waitFor();
});

// An out-of-order older X-HQ-Rev response must never regress the unread badge after acknowledge.
test("a delayed response with an older X-HQ-Rev cannot regress the unread badge", async (t) => {
  const { page, env, messages, me: owner } = await open(t);
  const member = await colleague({ env, messages }, owner);
  await publish(env, member, { ...opening("未读测试"), title: "徽章单调性" });
  await page.goto(env.ORIGIN);
  const attention = page.getByRole("link", { name: /动态/ });
  await attention.waitFor();
  assert.match((await attention.getAttribute("aria-label")) ?? "", /1 条未读/);

  // Capture a real /api/posts response BEFORE opening the Post (rev R, X-HQ-Unread: 1),
  // hold delivery until after acknowledge clears unread (rev R+1), then deliver and confirm badge stays 0.
  const captured = Promise.withResolvers<void>();
  const holdPosts = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  let held = false;
  await page.route("**/api/posts", async (route) => {
    if (held) return route.continue();
    held = true;
    const req = route.request();
    const res = await worker.fetch(
      new Request(req.url(), {
        method: req.method(),
        headers: {
          ...req.headers(),
          cookie: `__Host-hq=${owner}`,
          origin: env.ORIGIN,
        },
        body: req.postData() ?? undefined,
      }),
      env,
    );
    const body = Buffer.from(await res.arrayBuffer());
    const headers = Object.fromEntries(res.headers.entries());
    assert.equal(headers["x-hq-unread"], "1");
    assert.ok(Number(headers["x-hq-rev"]) > 0);
    captured.resolve();
    await holdPosts.promise;
    await route.fulfill({ status: res.status, headers, body });
    delivered.resolve();
  });

  // Trigger /api/posts via sort toggle and wait until the stale unread=1 response is captured.
  await page.getByRole("button", { name: "帖子排列" }).click();
  await page.getByRole("button", { name: "最新发布" }).click();
  await captured.promise;

  // Open the Post and wait for acknowledge to clear unread to 0.
  await page.getByRole("link", { name: /徽章单调性/ }).click();
  await page.getByRole("heading", { name: "徽章单调性" }).waitFor();
  await page.waitForFunction(
    () => document.querySelector("a.attention")?.getAttribute("aria-label") === "动态",
  );

  // Release the stale unread=1 response and wait for browser delivery + microtask flush.
  const finished = page.waitForResponse((res) => res.url().endsWith("/api/posts"));
  holdPosts.resolve();
  await delivered.promise;
  await finished;
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));
  assert.equal(await attention.getAttribute("aria-label"), "动态");
});

// Aborting the lazy Viewer chunk must show a recoverable error dialog and succeed on retry,
// while pressing Escape during a slow load cancels without reopening once the chunk arrives.
test("a failed Viewer chunk load recovers via retry and slow loads cancel on Escape", async (t) => {
  const { page, env, me } = await open(t);
  google(t);
  const { handle } = await sendUpload(env, me, "样张.png", png, { kind: "attachment" });
  const { post } = await publish(env, me, { ...opening(""), blocks: [attachmentBlock(handle)] });
  let mode: "abort" | "hold" | "allow" = "abort";
  const holdChunk = Promise.withResolvers<void>();
  const chunkRequested = Promise.withResolvers<void>();
  await page.route("**/assets/Viewer-*.js", async (route) => {
    if (mode === "abort") return route.abort("failed");
    if (mode === "hold") {
      chunkRequested.resolve();
      await holdChunk.promise;
    }
    return route.continue();
  });
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const openBtn = page.getByRole("button", { name: "预览样张.png" });
  await openBtn.click();
  const dialog = page.getByRole("dialog", { name: "预览" });
  await dialog
    .getByRole("alert")
    .filter({ hasText: /无法打开预览/ })
    .waitFor();
  // Switch to slow-load mode on retry, then press Escape to cancel before chunk resolves.
  mode = "hold";
  await dialog.getByRole("button", { name: "重试" }).click();
  await chunkRequested.promise;
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  mode = "allow";
  holdChunk.resolve();
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
  assert.equal(await dialog.count(), 0);
  // Opening again uses the loaded Viewer module cleanly.
  await openBtn.click();
  await page.getByRole("dialog").getByRole("img", { name: "样张.png" }).waitFor();
});
