import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { home } from "../../src/admission.ts";
import { deactivate } from "../../src/members.ts";
import { publish } from "../../src/posts.ts";
import { trash } from "../../src/trash.ts";
import { opening } from "../post-data.ts";
import { app } from "../provider.ts";
import { colleague } from "../site.ts";
import { open } from "./browser.ts";

const labels = "**/api/draftLabels";

async function savedReply(t: TestContext) {
  const setup = await open(t, true);
  const { page, env, me: writer } = setup;
  const person = (await home(env, await colleague(setup, writer))).me;
  const head = await publish(env, writer, opening("展期"));
  const reply = await publish(env, writer, { ...opening("布展"), post: head.post });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  const add = async (name: RegExp, seq: number) => {
    await button("@ 提及成员").click();
    await page.getByRole("dialog").getByRole("button", { name }).click();
    await button("# 帖内引用").click();
    await button(`引用 #${seq}`).click();
  };
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await button("写回复").click();
  await add(/李澄/, 2);
  await button("取消").click();
  return { page, env, writer, person, head, reply, button, editor, add };
}

// ADR 0018. A reply can change while its saved mentions and citations are resolving.
test("resuming resolves only draft IDs and preserves new selections during lookup", async (t) => {
  const { page, person, head, reply, button, editor, add } = await savedReply(t);
  const saved = await page.evaluate(() => JSON.stringify(localStorage));
  assert.doesNotMatch(saved, /李澄|#2/);
  const release = Promise.withResolvers<void>();
  await page.route(
    labels,
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    const pending = page.waitForRequest(labels);
    await button("写回复").click();
    assert.deepEqual((await pending).postDataJSON(), {
      members: [person.id],
      citations: { id: head.post, entries: [reply.entry] },
    });
    await add(/李文/, 1);
    release.resolve();
    await editor.getByText("@李澄", { exact: true }).waitFor();
    for (const label of ["#1", "@李文", "#2"]) {
      assert.equal(await editor.getByText(label, { exact: true }).count(), 1);
    }
  } finally {
    release.resolve();
  }
});

// ADR 0019. A failed refresh must not leave stale labels in the editor.
test("an older Worker can resolve a draft and a dropped refresh can retry", async (t) => {
  const { page, button, editor } = await savedReply(t);
  await page.route(
    labels,
    (route) => route.fulfill({ status: 404, json: { error: "此内容不可用" } }),
    { times: 1 },
  );
  await button("写回复").click();
  await editor.getByText("@李澄", { exact: true }).waitFor();
  await editor.getByText("#2", { exact: true }).waitFor();
  await page.route(labels, (route) => route.abort(), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button("重试").waitFor();
  assert.doesNotMatch(await editor.innerText(), /李澄|#2/);
  await button("重试").click();
  await button("重试").waitFor({ state: "hidden" });
  assert.equal(await editor.getByText("@李澄", { exact: true }).count(), 1);
  assert.equal(await editor.getByText("#2", { exact: true }).count(), 1);
});

test("a late response cannot restore an inactive name or a trashed citation", async (t) => {
  const { page, env, writer, person, reply, button, editor } = await savedReply(t);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    labels,
    async (route) => {
      const response = await app(env, writer).post("draftLabels", route.request().postDataJSON());
      held.resolve();
      await release.promise;
      await route.fulfill({ json: await response.json() });
    },
    { times: 1 },
  );
  try {
    await button("写回复").click();
    await held.promise;
    await deactivate(env, writer, { id: person.id });
    await trash(env, writer, { kind: "entry", id: reply.entry });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const missing = editor.getByText("此内容不可用", { exact: true });
    await missing.nth(1).waitFor();
    const late = page.waitForResponse(labels);
    release.resolve();
    await (await late).finished();
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    assert.equal(await missing.count(), 2);
  } finally {
    release.resolve();
  }
});

test("a denied Post never retries through the two full pickers", async (t) => {
  const { page, env, writer, head, button, editor } = await savedReply(t);
  await trash(env, writer, { kind: "post", id: head.post });
  const pickers: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/directory" || path === "/api/citations") pickers.push(path);
  });
  const denied = page.waitForResponse(labels);
  await button("写回复").click();
  assert.equal((await denied).status(), 404);
  await editor.getByText("此内容不可用", { exact: true }).nth(1).waitFor();
  assert.deepEqual(pickers, []);
});
