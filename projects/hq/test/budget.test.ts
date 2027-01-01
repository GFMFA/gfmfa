import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { acknowledge, activity, unread } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { drive, folder } from "../src/drive.ts";
import worker from "../src/index.ts";
import { deactivate } from "../src/members.ts";
import { nameKeys } from "../src/pinyin.ts";
import { history, myPosts, posts, publish, readPost, revise } from "../src/posts.ts";
import { scopeDigest } from "../src/recognition.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { bin, erase, expireTrash, restore, trash, trashItem } from "../src/trash.ts";
import { opening, para, prose, referenceBlock, web } from "./post-data.ts";
import { exchange, google, png, stored } from "./provider.ts";
import { colleague, observeBatches, org, pair } from "./site.ts";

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

test("dependencies and build output exclude pdfjs-dist, pdf.html, and runtime pinyin-pro", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.["pinyin-pro"], undefined);
  assert.equal(pkg.devDependencies?.["pinyin-pro"], undefined);
  assert.equal(pkg.dependencies?.["pdfjs-dist"], undefined);
  assert.equal(pkg.devDependencies?.["pdfjs-dist"], undefined);

  const keys = nameKeys("单于", "林川");
  for (const key of ["chanyu", "cy", "linchuan", "lc"]) assert.ok(keys.includes(key));
  assert.ok(nameKeys("曾红", "").includes("zenghong"));
  assert.ok(nameKeys("尉迟明", "").includes("yuchiming"));
  assert.ok(nameKeys("万俟明", "").includes("moqiming"));

  const outDir = new URL("../.cloudflare/output/v1/workers/default", import.meta.url);
  if (!existsSync(outDir)) return;
  const rootDir = outDir.pathname.replace(/^\/([A-Za-z]:)/, "$1");
  assert.ok(existsSync(join(rootDir, "bundle/index.js")), "Missing Worker bundle/index.js");
  assert.equal(existsSync(join(rootDir, "assets/pdf.html")), false, "pdf.html must not be built");
});

test("Folder Trash and restore avoid per-item statements and a second tree walk", async () => {
  const { env, admin } = await org();
  const space = "commons";
  const root = await folder(env, admin, { space, name: "资料" });
  const roundTrip = async (version: number) => {
    let statements = 0;
    let reads = 0;
    const measured = observeBatches(env, {
      after: (count, rowsRead) => {
        statements += count;
        reads += rowsRead;
      },
    });
    const { removal } = await trashItem(measured, admin, { id: root.id, version });
    const trash = { statements, reads };
    await restore(measured, admin, { id: root.id, removal });
    return [trash, { statements: statements - trash.statements, reads: reads - trash.reads }];
  };
  const empty = await roundTrip(root.version);
  const ids = Array.from({ length: 128 }, () => crypto.randomUUID());
  await env.DB.prepare(
    `INSERT INTO drive_items(id, space_id, parent_id, kind, name, creator_id, created_at)
     SELECT value, ?, ?, 'folder', '子项' || key, ?, ? FROM json_each(?)`,
  )
    .bind(space, root.id, root.creator, Date.now(), JSON.stringify(ids))
    .run();
  const populated = await roundTrip(root.version + 2);
  for (const [i, cost] of populated.entries()) {
    assert.equal(cost.statements, empty[i].statements);
    const extraReads = cost.reads - empty[i].reads;
    assert.ok(
      extraReads <= ids.length * 4,
      `Read ${extraReads} extra rows for ${ids.length} items`,
    );
  }
  const { items } = await drive(env, admin, { space, parent: root.id });
  assert.deepEqual(new Set(items.map((item) => item.id)), new Set(ids));
  assert.ok(items.every((item) => item.version === 3));
});

test("a large Folder enters and leaves Trash within D1's string limit", async () => {
  const { env, member } = await pair();
  const space = "commons";
  const root = await folder(env, member, { space, name: "资料" });
  // 51,283 UUIDs in one JSON array exceed D1's 2,000,000-byte limit, even if Miniflare accepts it.
  await env.DB.prepare(
    `WITH RECURSIVE children(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM children WHERE n < 51282)
     INSERT INTO drive_items(id, space_id, parent_id, kind, name, creator_id, created_at)
     SELECT printf('00000000-0000-4000-8000-%012d', n), ?, ?, 'folder', '子项' || n, ?, ?
     FROM children`,
  )
    .bind(space, root.id, root.creator, Date.now())
    .run();
  const checkBindings = (statement: D1PreparedStatement) =>
    new Proxy(statement, {
      get(stmt, key) {
        if (key === "bind") {
          return (...args: unknown[]) => {
            for (const arg of args) {
              if (typeof arg !== "string") continue;
              const bytes = Buffer.byteLength(arg);
              assert.ok(bytes <= 2_000_000, `D1 string parameter is ${bytes} bytes`);
            }
            return stmt.bind(...args);
          };
        }
        const value = Reflect.get(stmt, key);
        return typeof value === "function" ? value.bind(stmt) : value;
      },
    });
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "prepare") return (sql: string) => checkBindings(db.prepare(sql));
      const value = Reflect.get(db, key);
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  const limited = { ...env, DB };
  await trashItem(limited, member, root);
  assert.equal(await expireTrash(limited, Date.now() + 31 * 86400000), 1);
  assert.deepEqual(await bin(env, member, { space }), []);
});

test("hot read queries avoid full-table SCAN on data tables in EXPLAIN QUERY PLAN", async (t) => {
  const { env, admin: token } = await org();
  google(t);
  const { post } = await publish(env, token, { ...opening("首帖内容"), title: "查询计划" });
  await publish(env, token, { ...opening("第一条回复"), post });
  const doomed = await publish(env, token, { ...opening("回收站内容"), title: "回收站" });
  await trash(env, token, { id: doomed.post, kind: "post" });
  const dir = await folder(env, token, { space: "commons", name: "资料夹" });
  const file = await stored(env, token, "样图.png", png);
  const { origin, cookie } = await exchange(env, token);

  const rawOf = new WeakMap<object, D1PreparedStatement>();
  const metaOf = new WeakMap<object, { sql: string; args: unknown[] }>();
  const captured = new Map<string, { sql: string; args: unknown[] }>();
  const record = (sql: string, args: unknown[]) => {
    if (/^\s*(?:SELECT|WITH)\b/i.test(sql)) captured.set(sql, { sql, args });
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

  const names = Array.from({ length: 1024 }, (_, i) => `资料夹（${i + 2}）`);
  names.splice(1, 1);
  await env.DB.prepare(
    `INSERT INTO drive_items(id, space_id, kind, name, creator_id, created_at)
     SELECT 'sibling-' || key, 'commons', 'folder', value, ?, ? FROM json_each(?)`,
  )
    .bind(dir.creator, dir.created, JSON.stringify(names))
    .run();
  const checkSuggestion = async (suggestedName: string, maxRows: number) => {
    await assert.rejects(folder(spyEnv, token, { space: "commons", name: dir.name }), {
      status: 409,
      suggestedName,
    });
    for (const { sql, args } of captured.values()) {
      const { meta } = await env.DB.prepare(sql)
        .bind(...args)
        .all();
      assert.ok(meta.rows_read <= maxRows, `Naming a Folder read ${meta.rows_read} rows:\n${sql}`);
    }
  };
  await checkSuggestion("资料夹（3）", 32);
  await folder(env, token, { space: "commons", name: "资料夹（3）" });
  // Allow two reads per occupied name plus fixed overhead, even past 1,000 consecutive names.
  await checkSuggestion("资料夹（1026）", 2 * 1025 + 32);

  await home(spyEnv, token);
  await posts(spyEnv, token, { space: "commons" });
  await readPost(spyEnv, token, { id: post });
  await readPost(spyEnv, token, { id: post, view: "gallery" });
  await readPost(spyEnv, token, { id: post, view: "table", filter: "回复" });
  await drive(spyEnv, token, { space: "commons" });
  await activity(spyEnv, token);
  await unread(spyEnv, token);
  await myPosts(spyEnv, token);
  await bin(spyEnv, token, { space: "commons" });
  await expireTrash(spyEnv, Date.now() + 31 * 86400000);
  const mediaRes = await worker.fetch(
    new Request(`${origin}/m/${file.handle}`, { headers: { cookie } }),
    spyEnv,
  );
  assert.equal(mediaRes.status, 200);

  assert.ok(captured.size >= 15, `Expected at least 15 captured queries, got ${captured.size}`);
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
    "candidates",
  ]);
  for (const { sql, args } of captured.values()) {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...args)
      .all<{ detail: string }>();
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

test("a Post list reads at most one extra D1 row per live reply", async () => {
  const { env, admin } = await org();
  const { post } = await publish(env, admin, opening("拍摄计划"));
  let reads = 0;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          const results = await db.batch(statements);
          for (const result of results) reads += result.meta.rows_read;
          return results;
        };
      const method = Reflect.get(db, key);
      return typeof method === "function" ? method.bind(db) : method;
    },
  });
  const list = () => posts({ ...env, DB }, admin, { space: "commons" });
  await publish(env, admin, { ...opening("约在河边"), post });
  assert.equal((await list())[0].replies, 1);
  const baseline = reads;
  assert.ok(baseline > 0);
  await publish(env, admin, { ...opening("八点集合"), post });
  const removed = await publish(env, admin, { ...opening("改到九点"), post });
  await trash(env, admin, { kind: "entry", id: removed.entry });
  reads = 0;
  const [row] = await list();
  assert.equal(row.replies, 2);
  assert.ok(reads - baseline <= 1, `Read ${reads - baseline} extra rows for one reply`);
});

// Security & SSR hydration fail-closed contracts across concurrent revocation and revision skew.
test("SSR hydration and X-HQ-Scope fail closed across concurrent revocation and revision skew", async () => {
  const kit = await pair();
  const { env, admin: orgAdmin, member } = kit;
  const memberId = (await home(env, member)).me.id;
  const dirItem = await folder(env, orgAdmin, { space: "commons", name: "文档" });
  const { post, entry: firstEntry } = await publish(env, orgAdmin, {
    ...opening("竞态测试"),
    title: "竞态主帖",
  });
  await publish(env, member, {
    ...opening(""),
    blocks: [
      para(
        { kind: "text", text: "协作回复 " },
        { kind: "mention", member: memberId },
        { kind: "text", text: " 参考 " },
        { kind: "citation", entry: firstEntry },
        { kind: "text", text: " " },
        web("https://example.org/spec", "spec"),
      ),
      referenceBlock(dirItem.id, "folder"),
    ],
    post,
    replyTo: firstEntry,
  });

  const digestOf = async (token: string) => {
    const h = await home(env, token);
    return { home: h, digest: scopeDigest(h.me, h.spaces) };
  };
  const onBatch = (before: Record<number, () => Promise<unknown>>) =>
    observeBatches(env, { before });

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
      const { digest } = await digestOf(member);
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
    const { digest: eraseDigest } = await digestOf(member);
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

  // Entry 1 MB size cap enforcement.
  const urlBatch = (n: number, ch: string) =>
    Array.from({ length: n }, (_, i) => web(`https://example.org/${ch.repeat(3800)}/${i}`, ch));
  const linkPost = await publish(env, orgAdmin, {
    ...opening(""),
    blocks: [para(...urlBatch(120, "u"))],
  });
  await revise(env, orgAdmin, {
    id: linkPost.entry,
    version: 1,
    blocks: [prose("a".repeat(950_000))],
  });
  await assert.rejects(
    publish(env, orgAdmin, { ...opening(""), blocks: [para(...urlBatch(140, "v"))] }),
    /1 MB/,
  );

  // Concurrent deactivation during API read fails closed with 401.
  const { digest: memberDigest } = await digestOf(member);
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
  const loggedOutStart = JSON.parse(
    (await loggedOutDoc.text()).match(
      /<script id="hq-start" type="application\/json">([\s\S]*?)<\/script>/,
    )?.[1] ?? "{}",
  ) as { home?: unknown; initial?: unknown };
  assert.equal(loggedOutStart.home, undefined);
  assert.equal(loggedOutStart.initial, undefined);

  // Cross-isolate D1 version bump (direct SQL write bypassing local JS memory) forces retry and X-HQ-Scope refresh
  {
    const { digest } = await digestOf(orgAdmin);
    let bumped = false;
    const remoteWriteRes = await postApi(
      onBatch({
        2: async () => {
          if (bumped) return;
          bumped = true;
          await env.DB.prepare(
            "UPDATE spaces SET content_version = content_version + 1, updated_at = updated_at + 1 WHERE id = 'commons'",
          ).run();
        },
      }),
      orgAdmin,
      "posts",
      { space: "commons" },
      { "x-hq-scope": digest },
    );
    assert.equal(remoteWriteRes.status, 200);
    assert.equal(bumped, true);
  }

  // Acknowledging the Post brings unread to 0 cleanly.
  const latestHome = await home(env, orgAdmin);
  await acknowledge(env, orgAdmin, { post, through: latestHome.revision });
  assert.equal((await home(env, orgAdmin)).unread, 0);
});
