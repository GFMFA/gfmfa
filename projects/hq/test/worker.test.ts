import assert from "node:assert/strict";
import { test } from "node:test";
import { folder } from "../src/drive.ts";
import worker from "../src/index.ts";
import { invite } from "../src/invitations.ts";
import { createSpace } from "../src/spaces.ts";
import { trashItem } from "../src/trash.ts";
import { app, google, png, sendUpload, upload } from "./provider.ts";
import { bootstrap, codeFor, colleague, org, pair, site } from "./site.ts";

// #107 and #92: link previews are anonymous, neutral and repeatable.
// https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Methods/HEAD
test("invitation previews hide identity and do not spend a use", async () => {
  const { env, admin: orgAdmin } = await org();
  const { link } = await invite(env, orgAdmin, { email: "guest@example.org", note: "本周来访" });
  for (const method of ["HEAD", "GET", "GET"]) {
    const response = await worker.fetch(new Request(link, { method }), env);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.doesNotMatch(html + JSON.stringify([...response.headers]), /样例|李文|guest|本周来访/);
    if (method === "HEAD") assert.equal(html, "");
    else assert.match(html, /<title>受邀加入 HQ<\/title>/);
  }
  const signed = await worker.fetch(
    new Request(link, { headers: { cookie: `__Host-hq=${orgAdmin}` } }),
    env,
  );
  assert.equal(signed.status, 303);
  assert.equal(new URL(signed.headers.get("location") ?? "", link).href, `${env.ORIGIN}/`);
});

// #107 and https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
test("only same-origin writes can sign in, and the session is host-only", async () => {
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const email = env.OWNER;
  const post = (name: string, input: unknown, origin = env.ORIGIN) =>
    worker.fetch(
      new Request(`${env.ORIGIN}/api/${name}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(input),
      }),
      env,
    );
  const before = messages.length;
  assert.equal((await post("requestCode", { email }, "https://other.test")).status, 403);
  assert.equal(messages.length, before);
  assert.equal((await post("requestCode", { email })).status, 200);
  const response = await post("verifyCode", { email, code: codeFor(messages, email) });
  const session = response.headers.get("set-cookie") ?? "";
  assert.match(session, /^__Host-hq=.+/);
  for (const attribute of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"])
    assert.ok(session.split(/;\s*/).includes(attribute));
  assert.doesNotMatch(session, /Domain=/i);
  assert.doesNotMatch(await response.text(), /session|token/);
});

// https://developers.cloudflare.com/d1/reference/time-travel/
// A D1 rollback can bring back an open gate. The outside fence must still hold.
test("a deployment fence blocks both origins independently of D1 state", async () => {
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const fenced = { ...env, MAINTENANCE: "closed" };
  for (const origin of [env.ORIGIN, env.MEDIA_ORIGIN]) {
    const response = await worker.fetch(new Request(`${origin}/`), fenced);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.doesNotMatch(await response.text(), /李文|样例/);
  }
});

// #92. Give the normal application its home-screen label and small mark.
// Invitation metadata stays anonymous even when the deployment has an identity.
test("home-screen metadata uses the configured identity only on normal pages", async () => {
  const { env, admin: orgAdmin } = await org();
  const link = await invite(env, orgAdmin);
  const regular = await (
    await worker.fetch(new Request(`${env.ORIGIN}/`), { ...env, ORG_SHORT_NAME: '图册 & "印刷"' })
  ).text();
  assert.match(
    regular,
    /<meta\b(?=[^>]*name="apple-mobile-web-app-title")(?=[^>]*content="图册 &amp; &quot;印刷&quot; HQ")/,
  );
  const icon = regular.match(/<link\b(?=[^>]*rel="icon")[^>]*href="([^"]+)"/)?.[1];
  assert.ok(icon && icon !== "data:,");
  const neutral = await (await worker.fetch(new Request(link.link), env)).text();
  assert.doesNotMatch(neutral, /样例/);
  assert.equal(neutral.includes(icon), false);
  assert.match(neutral, /<title>受邀加入 HQ<\/title>/);
});

// #107: a private destination stays hidden even if the caller guesses a conflicting name.
test("only a permitted upload receives a suggested name alongside the conflict message", async (t) => {
  const kit = await site();
  google(t);
  const orgAdmin = await bootstrap(kit.env, kit.messages);
  const owner = app(kit.env, await colleague(kit, orgAdmin));
  const room = await owner.post("createSpace", { name: "校对", private: true });
  const { id: space } = await room.json<{ id: string }>();
  const name = "南岸“首班”\u2028记录.txt";
  assert.ok((await owner.post("folder", { space, name })).ok);
  const file = upload(name, new Uint8Array([1]), space);
  const hidden = await app(kit.env, orgAdmin).post("begin", file);
  assert.equal(hidden.status, 404);
  assert.deepEqual(await hidden.json(), { error: "此内容不可用" });

  const conflict = await owner.post("begin", file);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    error: "已有同名文件或文件夹，可改为“南岸“首班”\u2028记录（2）.txt”。",
    suggestedName: "南岸“首班”\u2028记录（2）.txt",
  });
});

test("destination browsing returns only live Folders while ordinary Drive reads keep Files", async (t) => {
  const { env, admin, member } = await pair();
  google(t);
  const { id: space } = await createSpace(env, member, { name: "校对", private: true });
  const parent = await folder(env, member, { space, name: "初选" });
  const path = { space, parent: parent.id };
  const child = await folder(env, member, { ...path, name: "二轮" });
  const removed = await folder(env, member, { ...path, name: "弃稿" });
  await trashItem(env, member, { id: removed.id, version: removed.version });
  const { file } = await sendUpload(env, member, "南岸.png", png, path);
  const reader = app(env, member);
  const picker = { ...path, foldersOnly: true };
  const response = await reader.post("drive", picker);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    path: [{ id: parent.id, name: "初选" }],
    items: [child],
  });
  const ordinary = await reader.post("drive", path);
  const { items } = await ordinary.json<{ items: { id: string }[] }>();
  assert.deepEqual(
    items.map((item) => item.id),
    [child.id, file],
  );
  assert.equal((await app(env, admin).post("drive", picker)).status, 404);
});

// #160 Acceptance Criterion #2: missing or incompatible D1 schema fails closed with HTTP 503.
test("the Worker returns HTTP 503 when D1 schema or installation metadata is missing or incompatible", async () => {
  const { env } = await site();
  // Incompatible schema_version
  await env.DB.prepare("UPDATE installation SET schema_version = 1 WHERE id = 1").run();
  for (const request of [
    new Request(`${env.ORIGIN}/`),
    new Request(`${env.ORIGIN}/join/${crypto.randomUUID()}`),
    new Request(`${env.ORIGIN}/api/requestCode`, {
      method: "POST",
      headers: { origin: env.ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ email: env.OWNER }),
    }),
    new Request(`${env.MEDIA_ORIGIN}/m/${crypto.randomUUID()}`),
  ]) {
    const res = await worker.fetch(request, env);
    assert.equal(res.status, 503, `Expected 503 for ${request.url} on incompatible schema`);
  }

  // Missing installation table (simulates unmigrated or empty database)
  await env.DB.prepare("DROP TABLE installation").run();
  for (const request of [
    new Request(`${env.ORIGIN}/`),
    new Request(`${env.ORIGIN}/join/${crypto.randomUUID()}`),
    new Request(`${env.ORIGIN}/api/requestCode`, {
      method: "POST",
      headers: { origin: env.ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ email: env.OWNER }),
    }),
    new Request(`${env.MEDIA_ORIGIN}/m/${crypto.randomUUID()}`),
  ]) {
    const res = await worker.fetch(request, env);
    assert.equal(
      res.status,
      503,
      `Expected 503 for ${request.url} when installation table is missing`,
    );
  }
});
