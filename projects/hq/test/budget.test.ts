import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { activity, unread } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { drive, folder } from "../src/drive.ts";
import worker from "../src/index.ts";
import { deactivate } from "../src/members.ts";
import { history, myPosts, posts, publish, readPost } from "../src/posts.ts";
import { scopeDigest } from "../src/recognition.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { bin, erase, expireTrash, trash } from "../src/trash.ts";
import { opening, prose, referenceBlock } from "./post-data.ts";
import { exchange, google, png, stored } from "./provider.ts";
import { colleague, org, pair } from "./site.ts";

function postApi(
  env: Env,
  token: string,
  name: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return worker.fetch(
    new Request(`${env.ORIGIN}/api/${name}`, {
      method: "POST",
      headers: {
        origin: env.ORIGIN,
        cookie: `__Host-hq=${token}`,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    env,
  );
}

test("hot read queries avoid full-table SCAN on data tables in EXPLAIN QUERY PLAN", async (t) => {
  const { env, admin: token } = await org();
  google(t);
  const { post } = await publish(env, token, { ...opening("首帖内容"), title: "查询计划" });
  await publish(env, token, { ...opening("第一条回复"), post });
  const doomed = await publish(env, token, { ...opening("回收站内容"), title: "回收站" });
  await trash(env, token, { id: doomed.post, kind: "post" });
  await folder(env, token, { space: "commons", name: "资料夹" });
  const file = await stored(env, token, "样图.png", png);
  const { origin, cookie } = await exchange(env, token);

  const rawOf = new WeakMap<object, D1PreparedStatement>();
  const metaOf = new WeakMap<object, { sql: string; args: unknown[] }>();
  const captured = new Map<string, { sql: string; args: unknown[] }>();
  let readCount = 0;
  const record = (sql: string, args: unknown[]) => {
    if (!/^\s*(?:SELECT|WITH)\b/i.test(sql)) return;
    readCount++;
    captured.set(sql, { sql, args });
  };
  const wrapStmt = (
    real: D1PreparedStatement,
    sql: string,
    args: unknown[],
  ): D1PreparedStatement => {
    const proxy = new Proxy(real, {
      get(s, prop) {
        if (prop === "bind") {
          return (...next: unknown[]) => wrapStmt(s.bind(...next), sql, next);
        }
        if (prop === "all" || prop === "first" || prop === "run") {
          return (...callArgs: unknown[]) => {
            record(sql, args);
            return (s[prop] as (...a: unknown[]) => unknown)(...callArgs);
          };
        }
        const value = Reflect.get(s, prop);
        return typeof value === "function" ? value.bind(s) : value;
      },
    });
    rawOf.set(proxy, real);
    metaOf.set(proxy, { sql, args });
    return proxy;
  };
  const spyEnv: Env = {
    ...env,
    DB: new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => wrapStmt(target.prepare(sql), sql, []);
        }
        if (prop === "batch") {
          return (stmts: D1PreparedStatement[]) => {
            for (const s of stmts) {
              const info = metaOf.get(s);
              if (info) record(info.sql, info.args);
            }
            return target.batch(stmts.map((s) => rawOf.get(s) ?? s));
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };

  async function measure<T>(name: string, run: () => Promise<T>) {
    const before = readCount;
    const result = await run();
    assert.ok(readCount > before, `No read queries captured for ${name}`);
    return result;
  }

  await measure("home", () => home(spyEnv, token));
  await measure("posts", () => posts(spyEnv, token, { space: "commons" }));
  await measure("discussion", () => readPost(spyEnv, token, { id: post }));
  await measure("gallery", () => readPost(spyEnv, token, { id: post, view: "gallery" }));
  await measure("filtered table", () =>
    readPost(spyEnv, token, { id: post, view: "table", filter: "回复" }),
  );
  await measure("drive", () => drive(spyEnv, token, { space: "commons" }));
  await measure("activity", () => activity(spyEnv, token));
  await measure("unread", () => unread(spyEnv, token));
  await measure("my posts", () => myPosts(spyEnv, token));
  await measure("trash", () => bin(spyEnv, token, { space: "commons" }));
  await measure("expiry", () => expireTrash(spyEnv, Date.now() + 31 * 86400000));
  const mediaRes = await measure("media", () =>
    worker.fetch(new Request(`${origin}/m/${file.handle}`, { headers: { cookie } }), spyEnv),
  );
  assert.equal(mediaRes.status, 200);

  const allowedScans = new Set([
    "spaces",
    "sp",
    "space_managers",
    "installation",
    "json_each",
    "SUBQUERY",
    "CONSTANT",
    "MATERIALIZED",
    "hits",
    "vis",
    "me",
    "trail",
    "tree",
  ]);
  const queries = [...captured.values()];
  const plans = await env.DB.batch<{ detail: string }>(
    queries.map(({ sql, args }) => env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...args)),
  );
  assert.equal(plans.length, queries.length);
  for (const [index, plan] of plans.entries()) {
    const { sql } = queries[index];
    assert.ok(plan.results.length, sql);
    const bad = plan.results.filter((r) => {
      const m = /\bSCAN\s+(?:TABLE\s+)?(\w+)/i.exec(r.detail);
      return m ? !allowedScans.has(m[1]) : false;
    });
    assert.deepEqual(
      bad,
      [],
      `Unexpected full-table SCAN for SQL:\n${sql}\nPlan: ${JSON.stringify(plan.results)}`,
    );
  }
});

// Security & SSR hydration fail-closed contracts across concurrent revocation and revision skew.
test("SSR hydration and X-HQ-Scope fail closed across concurrent revocation and revision skew", async () => {
  const kit = await pair();
  const { env, admin: orgAdmin, member } = kit;
  const memberId = (await home(env, member)).me.id;
  const digestOf = async (token: string) => {
    const h = await home(env, token);
    return scopeDigest(h.me, h.spaces);
  };
  const onBatch = (hooks: Record<number, () => Promise<unknown>>): Env => {
    let calls = 0;
    return {
      ...env,
      DB: new Proxy(env.DB, {
        get(target, prop, receiver) {
          if (prop === "batch") {
            return async (stmts: D1PreparedStatement[]) => {
              await hooks[++calls]?.();
              return target.batch(stmts);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    };
  };

  // Hashed static assets serve when open and fail closed with 503 when closed.
  const assetEnv: Env = {
    ...env,
    ASSETS: {
      async fetch(input: RequestInfo | URL) {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.pathname.startsWith("/assets/"))
          return new Response("export {};", {
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        return env.ASSETS.fetch(input);
      },
    } as Fetcher,
  };
  for (const origin of [assetEnv.ORIGIN, assetEnv.MEDIA_ORIGIN]) {
    const res = await worker.fetch(new Request(`${origin}/assets/runtime-12345678.js`), assetEnv);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
    const closedRes = await worker.fetch(new Request(`${origin}/assets/runtime-12345678.js`), {
      ...assetEnv,
      MAINTENANCE: "closed",
    });
    assert.equal(closedRes.status, 503);
  }

  // Concurrent Space revocation during SSR and SPA API reads must fail closed with zero leakage.
  const secret = await createSpace(env, orgAdmin, { name: "撤权测试空间", private: true });
  await membership(env, orgAdmin, { id: secret.id, member: memberId, add: true });
  const secretPost = await publish(env, orgAdmin, {
    ...opening("绝密正文内容", secret.id),
    title: "绝密标题",
  });
  const secretFolder = await folder(env, orgAdmin, { space: secret.id, name: "绝密文件夹" });
  const crossRefPost = await publish(env, orgAdmin, {
    ...opening(""),
    blocks: [prose("跨空间引用"), referenceBlock(secretFolder.id, "folder")],
  });
  const secretTargets = [
    ["posts", { space: secret.id }],
    ["readPost", { id: secretPost.post }],
    ["drive", { space: secret.id }],
  ] as const;
  const revokeSecret = () =>
    membership(env, orgAdmin, { id: secret.id, member: memberId, add: false });
  const grantSecret = () =>
    membership(env, orgAdmin, { id: secret.id, member: memberId, add: true });

  for (const targetBatch of [1, 2]) {
    await grantSecret();
    const revokedDoc = await worker.fetch(
      new Request(`${env.ORIGIN}/s/${secret.id}`, { headers: { cookie: `__Host-hq=${member}` } }),
      onBatch({ [targetBatch]: revokeSecret }),
    );
    assert.equal(revokedDoc.status, 200);
    assert.doesNotMatch(await revokedDoc.text(), /撤权测试空间|绝密标题|绝密正文内容/);
  }

  for (const [apiName, payload] of secretTargets) {
    for (const targetBatch of [1, 2]) {
      await grantSecret();
      const digest = await digestOf(member);
      const res = await postApi(
        onBatch({ [targetBatch]: revokeSecret }),
        member,
        apiName,
        payload,
        { "x-hq-scope": digest },
      );
      assert.equal(res.status, 404, `${apiName} batch ${targetBatch} must fail closed`);
      assert.equal(res.headers.get("X-HQ-Scope"), "changed");
      assert.doesNotMatch(await res.text(), /撤权测试空间|绝密标题|绝密正文内容|绝密文件夹/);
    }
  }

  // Revoking Space B between waves of a Space A history() read must not leak Space B Drive links.
  await grantSecret();
  const before = await history(env, member, { id: crossRefPost.entry });
  assert.ok(Object.hasOwn(before.links, secretFolder.id));
  const crossHistory = await history(onBatch({ 2: revokeSecret }), member, {
    id: crossRefPost.entry,
  });
  assert.deepEqual(crossHistory.links, {});

  // Concurrent Post erasure must not serve erased content under a newer X-HQ-Rev.
  {
    const doomed = await publish(env, orgAdmin, {
      ...opening("将被擦除正文"),
      title: "即将擦除标题",
    });
    const eraseDigest = await digestOf(member);
    const eraseRes = await postApi(
      onBatch({
        2: () =>
          erase(env, orgAdmin, { kind: "post", id: doomed.post, confirm: true, fromTrash: false }),
      }),
      member,
      "posts",
      { space: "commons" },
      { "x-hq-scope": eraseDigest },
    );
    assert.equal(eraseRes.status, 200);
    assert.doesNotMatch(await eraseRes.text(), /即将擦除标题|将被擦除正文/);
  }

  // Concurrent deactivation during API read fails closed with 401.
  const memberDigest = await digestOf(member);
  const deniedApi = await postApi(
    onBatch({ 2: () => deactivate(env, orgAdmin, { id: memberId }) }),
    member,
    "posts",
    { space: "commons", order: "activity" },
    { "x-hq-scope": memberDigest },
  );
  assert.equal(deniedApi.status, 401);

  // Concurrent deactivation during SSR serves logged-out shell.
  const member2 = await colleague(kit, orgAdmin, "zhou@example.org", "周安");
  const member2Id = (await home(env, member2)).me.id;
  const loggedOutDoc = await worker.fetch(
    new Request(`${env.ORIGIN}/`, { headers: { cookie: `__Host-hq=${member2}` } }),
    onBatch({ 2: () => deactivate(env, orgAdmin, { id: member2Id }) }),
  );
  assert.equal(loggedOutDoc.status, 200);
  const html = await loggedOutDoc.text();
  const payload = html.match(/<script\b[^>]*\bid="hq-start"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(payload, "Missing sign-in configuration");
  const loggedOutStart = JSON.parse(payload) as { home?: unknown; initial?: unknown };
  assert.equal(loggedOutStart.home, undefined);
  assert.equal(loggedOutStart.initial, undefined);

  // #107. A concurrent publication must not be lost behind a newer revision.
  const digest = await digestOf(orgAdmin);
  const refreshed = await postApi(
    onBatch({
      2: () => publish(env, orgAdmin, { ...opening("稍后到达"), title: "刚发布的集合通知" }),
    }),
    orgAdmin,
    "posts",
    { space: "commons" },
    { "x-hq-scope": digest },
  );
  assert.equal(refreshed.status, 200);
  const rows = await refreshed.json<{ title: string }[]>();
  assert.ok(
    rows.some((row) => row.title === "刚发布的集合通知"),
    "Missing concurrent Post",
  );
});
