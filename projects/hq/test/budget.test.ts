import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { acknowledge, UNREAD_COUNT_SQL, unreadCountSql } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { folder } from "../src/drive.ts";
import worker from "../src/index.ts";
import { deactivate } from "../src/members.ts";
import { nameKeys } from "../src/pinyin.ts";
import { publish, revise } from "../src/posts.ts";
import { scopeDigest } from "../src/recognition.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { replyCardsSql } from "../src/view-index.ts";
import { block, opening, referenceBlock } from "./post-data.ts";
import { bootstrap, colleague, org, site } from "./site.ts";

function countD1(env: Env) {
  let rtts = 0;
  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === "bind") return (...args: unknown[]) => wrapStmt(target.bind(...args));
        if (prop === "first" || prop === "all" || prop === "run" || prop === "raw") {
          return (...args: unknown[]) => {
            rtts++;
            return (target[prop] as (...a: unknown[]) => unknown)(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  const db = new Proxy(env.DB, {
    get(target, prop, receiver) {
      if (prop === "prepare") return (sql: string) => wrapStmt(target.prepare(sql));
      if (prop === "batch" || prop === "exec") {
        return (...args: unknown[]) => {
          rtts++;
          return (target[prop] as (...a: unknown[]) => unknown)(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    env: { ...env, DB: db },
    reset: () => (rtts = 0),
    get rtts() {
      return rtts;
    },
  };
}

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

// Performance budget: keep Worker bundle lean and free of runtime pinyin-pro bloat.
test("build output and dependencies stay within the bundle budget", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.["pinyin-pro"], undefined);
  assert.equal(pkg.devDependencies?.["pinyin-pro"], undefined);

  const keys = nameKeys("单于", "林川");
  for (const key of ["chanyu", "cy", "linchuan", "lc"]) assert.ok(keys.includes(key));
  assert.ok(nameKeys("曾红", "").includes("zenghong"));
  assert.ok(nameKeys("尉迟明", "").includes("yuchiming"));
  assert.ok(nameKeys("万俟明", "").includes("moqiming"));

  const outDir = new URL("../.cloudflare/output/v1/workers/default", import.meta.url);
  if (!existsSync(outDir)) return;
  const rootDir = outDir.pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const workerEntry = join(rootDir, "bundle/index.js");
  assert.ok(existsSync(workerEntry), "Missing Worker bundle/index.js");
  assert.ok(
    statSync(workerEntry).size <= 430_000,
    `Worker index.js exceeded 430 KB budget: ${statSync(workerEntry).size}`,
  );
  const workerAssets = join(rootDir, "bundle/assets");
  const pinyinChunk = readdirSync(workerAssets).find((f) => /^pinyin-.*\.js$/.test(f));
  assert.ok(pinyinChunk, "Missing lazy pinyin chunk");
  assert.ok(statSync(join(workerAssets, pinyinChunk)).size <= 45_000);

  const clientAssets = join(rootDir, "assets/assets");
  const appCss = readdirSync(clientAssets).find((f) => /^app-.*\.css$/.test(f));
  assert.ok(appCss, "Missing cold app-*.css");
  assert.ok(statSync(join(clientAssets, appCss)).size <= 40_000);
  const indexHtml = readFileSync(join(rootDir, "assets/index.html"), "utf8");
  const coldStylesheets = [...indexHtml.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert.equal(coldStylesheets.length, 1);
  assert.match(coldStylesheets[0], /^\/assets\/app-.*\.css$/);
  assert.doesNotMatch(indexHtml, /\/assets\/shared-.*\.js/);
});

// Performance budget: zero full-table SCAN records on hot queries.
test("hot read queries avoid full-table SCAN records in EXPLAIN QUERY PLAN", async () => {
  const { env, admin: token } = await org();
  const { post } = await publish(env, token, { ...opening("首帖内容"), title: "预算检查" });
  await publish(env, token, { ...opening("第一条回复"), post });
  await folder(env, token, { space: "commons", name: "资料夹" });
  const now = Date.now();
  const cards = replyCardsSql(post);

  const queries: [string, string, unknown[]][] = [
    [
      "posts listing",
      `SELECT p.id, e.id FROM current p
        LEFT JOIN current e ON e.kind='entry' AND e.post=p.id AND e.seq_num=1 AND e.trashed=0
        LEFT JOIN current m ON m.kind='member' AND m.id=e.author
        WHERE p.kind='post' AND p.space=? AND p.trashed=0`,
      ["commons"],
    ],
    [
      "posts reply agg",
      `SELECT post, count(*) AS n, max(published) AS activity FROM current
        WHERE kind='entry' AND space=? AND trashed=0 AND seq_num>1 GROUP BY post`,
      ["commons"],
    ],
    [
      "posts opening handles",
      `SELECT h.data FROM current e JOIN current h ON h.kind='handle' AND h.owner=e.id
        WHERE e.kind='entry' AND e.space=? AND e.seq_num=1 AND e.trashed=0 AND h.sub_kind='attachment'`,
      ["commons"],
    ],
    [
      "readPost index",
      "SELECT id, seq_num AS seq FROM current WHERE kind IN ('entry','anchor') AND post=? ORDER BY seq_num",
      [post],
    ],
    [
      "readPost entries",
      "SELECT data FROM current WHERE kind='entry' AND post=? AND trashed=0 ORDER BY seq_num LIMIT 31",
      [post],
    ],
    ["readPost reactions", "SELECT data FROM current WHERE kind='reaction' AND post=?", [post]],
    [
      "readPost handles",
      "SELECT data FROM current WHERE kind='handle' AND post=? AND sub_kind='attachment'",
      [post],
    ],
    [
      "drive listing",
      `SELECT data FROM current WHERE kind='item' AND space=? AND coalesce(parent,'')=?
        AND removed IS NULL ORDER BY sub_kind DESC, item_name, id`,
      ["commons", ""],
    ],
    [
      "pending uploads",
      `SELECT t.data FROM current s
        JOIN current m ON m.kind='member' AND m.id=s.member_ref
        JOIN current t ON t.kind='transfer' AND t.space=? AND t.member_ref=m.id
          AND t.handle_ref IS NULL AND t.sub_kind='file'
        WHERE s.kind='session' AND s.id=? AND s.expires>? AND m.active=1`,
      ["commons", token, now],
    ],
    ["directory", "SELECT data FROM current WHERE kind='member' AND active=1", []],
    [
      "myPosts",
      `SELECT p.id FROM current s
        JOIN current m ON m.kind='member' AND m.id=s.member_ref
        JOIN current e ON e.kind='entry' AND e.author=m.id AND e.seq_num=1 AND e.trashed=0
        JOIN current p ON p.kind='post' AND p.id=e.post AND p.trashed=0
        WHERE s.kind='session' AND s.id=? AND s.expires>? AND m.active=1`,
      [token, now],
    ],
    ["replyCards", cards.sql, [...cards.args]],
    ["unread", UNREAD_COUNT_SQL, [token, now]],
  ];

  assert.ok((await unreadCountSql(env.DB, token, now).first<{ n: number }>()) !== null);
  for (const [name, sql, args] of queries) {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...args)
      .all<{ detail: string }>();
    const scans = plan.results.filter((r) => /\bSCAN\b.*\brecords\b/i.test(r.detail));
    assert.deepEqual(
      scans,
      [],
      `Unexpected SCAN records for ${name}: ${JSON.stringify(plan.results)}`,
    );
  }
});

// Performance budget: D1 serial RTT ceilings, edge asset bypass, SSR hydration, and X-HQ-Scope.
test("hot routes stay within D1 RTT budgets and hydrate cold loads without extra POSTs", async () => {
  const kit = await site();
  const orgAdmin = await bootstrap(kit.env, kit.messages);
  const member = await colleague(kit, orgAdmin);
  const memberId = (await home(kit.env, member)).me.id;
  const dirItem = await folder(kit.env, orgAdmin, { space: "commons", name: "文档" });
  const { post, entry: firstEntry } = await publish(kit.env, orgAdmin, {
    ...opening("测试正文"),
    title: "首屏预算",
  });
  const r1 = await publish(kit.env, member, {
    operation: crypto.randomUUID(),
    space: "commons",
    blocks: [
      block("prose", [
        {
          kind: "paragraph",
          content: [
            { kind: "text", text: "协作回复 " },
            { kind: "mention", member: memberId },
            { kind: "text", text: " 参考 " },
            { kind: "citation", entry: firstEntry },
            { kind: "text", text: " " },
            {
              kind: "web",
              id: crypto.randomUUID(),
              url: "https://example.org/spec",
              label: "spec",
            },
          ],
        },
      ]),
      referenceBlock(dirItem.id, "folder"),
    ],
    post,
    replyTo: firstEntry,
  });
  await publish(kit.env, orgAdmin, { ...opening("跟进结论"), post, replyTo: r1.entry });

  // Write-time Entry.meta must avoid transferring full prose blocks, and Gallery must omit source URLs.
  const cardQuery = replyCardsSql(post, true);
  const cardRows = (
    await kit.env.DB.prepare(cardQuery.sql)
      .bind(...cardQuery.args)
      .all<{ meta: string | null; blocks: string | null }>()
  ).results;
  assert.equal(cardRows.length, 2);
  assert.ok(cardRows.every((row) => row.blocks === null));
  const galQuery = replyCardsSql(post, false);
  const galRows = (
    await kit.env.DB.prepare(galQuery.sql)
      .bind(...galQuery.args)
      .all<{ meta: string | null }>()
  ).results;
  assert.ok(galRows.every((row) => !row.meta?.includes("example.org")));

  const baseEnv: Env = {
    ...kit.env,
    ASSETS: {
      async fetch(input: RequestInfo | URL) {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.pathname.startsWith("/assets/"))
          return new Response("export {};", {
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        return kit.env.ASSETS.fetch(input);
      },
    } as Fetcher,
  };
  const metered = countD1(baseEnv);

  // 1. Hashed static assets bypass D1 when open and return 503 when closed.
  for (const origin of [baseEnv.ORIGIN, baseEnv.MEDIA_ORIGIN]) {
    metered.reset();
    const res = await worker.fetch(
      new Request(`${origin}/assets/runtime-12345678.js`),
      metered.env,
    );
    assert.equal(res.status, 200);
    assert.equal(metered.rtts, 0);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
    if (origin === baseEnv.MEDIA_ORIGIN) {
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
      assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
    }
    const closedRes = await worker.fetch(new Request(`${origin}/assets/runtime-12345678.js`), {
      ...metered.env,
      MAINTENANCE: "closed",
    });
    assert.equal(closedRes.status, 503);
  }

  // 2. Core read routes stay within D1 serial RTT ceilings.
  const ceilings: [string, unknown, number][] = [
    ["home", {}, 1],
    ["unread", {}, 1],
    ["posts", { space: "commons", order: "activity" }, 2],
    ["readPost", { id: post, order: "oldest" }, 2],
    ["readPost", { id: post, order: "grouped" }, 3],
    ["readPost", { id: post, view: "table", filter: "协作" }, 4],
    ["readPost", { id: post, view: "gallery" }, 4],
    ["drive", { space: "commons" }, 2],
    ["pending", { space: "commons" }, 1],
    ["directory", {}, 1],
  ];
  for (const [name, body, max] of ceilings) {
    metered.reset();
    const res = await postApi(metered.env, orgAdmin, name, body);
    assert.equal(res.status, 200);
    assert.ok(metered.rtts <= max, `${name} expected <=${max} RTTs, got ${metered.rtts}`);
  }

  // 3. Cold GET / embeds SSR home + initial posts JSON directly in the document.
  const doc = await worker.fetch(
    new Request(`${baseEnv.ORIGIN}/`, { headers: { cookie: `__Host-hq=${orgAdmin}` } }),
    baseEnv,
  );
  assert.equal(doc.status, 200);
  const embedded = (await doc.text()).match(
    /<script id="hq-start" type="application\/json">([\s\S]*?)<\/script>/,
  );
  assert.ok(embedded, "Expected SSR hydration script #hq-start");
  const start = JSON.parse(embedded[1]) as {
    home?: { unread?: number };
    initial?: { name: string; data: unknown[] };
  };
  assert.ok(start.home && typeof start.home.unread === "number");
  assert.equal(start.initial?.name, "posts");
  assert.equal(start.initial?.data.length, 1);

  // 4. Piggybacked X-HQ-Scope detects Space scope changes without leaking names.
  const currentHome = await home(kit.env, orgAdmin);
  const digest = scopeDigest(currentHome.me, currentHome.spaces);
  const matched = await postApi(
    baseEnv,
    orgAdmin,
    "posts",
    { space: "commons", order: "activity" },
    { "X-HQ-Scope": digest },
  );
  assert.equal(matched.headers.get("X-HQ-Scope"), "match");
  assert.equal(matched.headers.get("X-HQ-Unread"), "1");
  assert.ok(Number(matched.headers.get("X-HQ-Rev")) >= currentHome.revision);

  const secret = await createSpace(kit.env, member, { name: "内部项目", private: true });
  await membership(kit.env, member, { id: secret.id, member: currentHome.me.id, add: true });
  const changed = await postApi(
    baseEnv,
    orgAdmin,
    "posts",
    { space: "commons", order: "activity" },
    { "X-HQ-Scope": digest },
  );
  assert.equal(changed.headers.get("X-HQ-Scope"), "changed");
  assert.doesNotMatch(changed.headers.get("X-HQ-Scope") ?? "", /内部项目/);
});

// Deterministic concurrency & fail-closed revocation race tests for SSR and X-HQ-Scope.
test("SSR hydration and X-HQ-Scope fail closed across concurrent revocation and revision skew", async () => {
  const kit = await site();
  const orgAdmin = await bootstrap(kit.env, kit.messages);
  const member = await colleague(kit, orgAdmin);
  const memberId = (await home(kit.env, member)).me.id;
  const { post } = await publish(kit.env, orgAdmin, { ...opening("竞态测试"), title: "竞态主帖" });

  const injectOnBatch = (env: Env, targetBatch: number, hook: () => Promise<void>): Env => {
    let calls = 0;
    const db = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (++calls === targetBatch) await hook();
            return target.batch(stmts);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return { ...env, DB: db };
  };

  // 1. Concurrent Space revocation during SSR (both orders) must leak neither Space name nor Post body.
  const secret = await createSpace(kit.env, orgAdmin, { name: "撤权测试空间", private: true });
  await membership(kit.env, orgAdmin, { id: secret.id, member: memberId, add: true });
  const secretPost = await publish(kit.env, orgAdmin, {
    ...opening("绝密正文内容", secret.id),
    title: "绝密标题",
  });
  await folder(kit.env, orgAdmin, { space: secret.id, name: "绝密文件夹" });
  for (const targetBatch of [1, 2]) {
    await membership(kit.env, orgAdmin, { id: secret.id, member: memberId, add: true });
    const ssrRevokeEnv = injectOnBatch(kit.env, targetBatch, () =>
      membership(kit.env, orgAdmin, { id: secret.id, member: memberId, add: false }),
    );
    const revokedDoc = await worker.fetch(
      new Request(`${kit.env.ORIGIN}/s/${secret.id}`, {
        headers: { cookie: `__Host-hq=${member}` },
      }),
      ssrRevokeEnv,
    );
    assert.equal(revokedDoc.status, 200);
    const html = await revokedDoc.text();
    assert.doesNotMatch(html, /撤权测试空间|绝密标题|绝密正文内容/);
  }

  // 1a. Concurrent Space revocation during SPA API reads (both orders) must fail closed with 404 and zero leakage.
  for (const [apiName, payload] of [
    ["posts", { space: secret.id }],
    ["readPost", { id: secretPost.post }],
    ["drive", { space: secret.id }],
  ] as const) {
    for (const targetBatch of [1, 2]) {
      await membership(kit.env, orgAdmin, { id: secret.id, member: memberId, add: true });
      const withSecret = await home(kit.env, member);
      const preDigest = scopeDigest(withSecret.me, withSecret.spaces);
      const apiRevokeEnv = injectOnBatch(kit.env, targetBatch, () =>
        membership(kit.env, orgAdmin, { id: secret.id, member: memberId, add: false }),
      );
      const res = await postApi(apiRevokeEnv, member, apiName, payload, {
        "x-hq-scope": preDigest,
      });
      assert.equal(res.status, 404, `${apiName} batch ${targetBatch} must fail closed`);
      assert.equal(res.headers.get("X-HQ-Scope"), "changed");
      assert.doesNotMatch(await res.text(), /撤权测试空间|绝密标题|绝密正文内容|绝密文件夹/);
    }
  }

  // 1a2. Multi-step reverse revision skew on confirmed scope change must emit X-HQ-Scope: changed on 409.
  {
    const withCommons = await home(kit.env, member);
    const preDigest = scopeDigest(withCommons.me, withCommons.spaces);
    let batchNum = 0;
    const skew409Env: Env = {
      ...kit.env,
      DB: new Proxy(kit.env.DB, {
        get(target, prop, receiver) {
          if (prop === "batch") {
            return async (stmts: D1PreparedStatement[]) => {
              batchNum++;
              if (batchNum === 2) {
                await membership(kit.env, orgAdmin, {
                  id: secret.id,
                  member: memberId,
                  add: true,
                });
              } else if (batchNum === 3) {
                await publish(kit.env, orgAdmin, { ...opening("二次偏斜-1") });
              } else if (batchNum === 4) {
                await publish(kit.env, orgAdmin, { ...opening("二次偏斜-2") });
              }
              return target.batch(stmts);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    };
    const res = await postApi(
      skew409Env,
      member,
      "posts",
      { space: "commons" },
      {
        "x-hq-scope": preDigest,
      },
    );
    assert.equal(res.status, 409);
    assert.equal(res.headers.get("X-HQ-Scope"), "changed");
  }

  // 1b. Entry 1 MB size cap must measure the stored record with meta.urls and drop stale meta on edit.
  const bigUrls = Array.from({ length: 120 }, (_, i) => ({
    kind: "web" as const,
    id: crypto.randomUUID(),
    url: `https://example.org/${"u".repeat(3800)}/${i}`,
    label: "u",
  }));
  const linkPost = await publish(kit.env, orgAdmin, {
    operation: crypto.randomUUID(),
    space: "commons",
    blocks: [block("prose", [{ kind: "paragraph", content: bigUrls }])],
  });
  // Removing links and replacing with ~950 KB plain text must succeed (old meta.urls not counted).
  await revise(kit.env, orgAdmin, {
    id: linkPost.entry,
    version: 1,
    blocks: [
      block("prose", [
        { kind: "paragraph", content: [{ kind: "text", text: "a".repeat(950_000) }] },
      ]),
    ],
  });
  // Exceeding 1 MB once meta.urls is computed must be rejected with 413.
  const nearCapUrls = Array.from({ length: 140 }, (_, i) => ({
    kind: "web" as const,
    id: crypto.randomUUID(),
    url: `https://example.org/${"v".repeat(3800)}/${i}`,
    label: "v",
  }));
  await assert.rejects(
    publish(kit.env, orgAdmin, {
      operation: crypto.randomUUID(),
      space: "commons",
      blocks: [block("prose", [{ kind: "paragraph", content: nearCapUrls }])],
    }),
    /1 MB/,
  );

  // 2. Concurrent write advancing revision aligns X-HQ-Rev & X-HQ-Unread.
  const preHome = await home(kit.env, member);
  const memberDigest = scopeDigest(preHome.me, preHome.spaces);
  const skewEnv = injectOnBatch(kit.env, 2, async () => {
    await publish(kit.env, orgAdmin, { ...opening("并发新回复"), post });
  });
  const skewed = await postApi(
    skewEnv,
    member,
    "posts",
    { space: "commons", order: "activity" },
    { "x-hq-scope": memberDigest },
  );
  assert.equal(skewed.status, 200);
  assert.equal(skewed.headers.get("X-HQ-Scope"), "match");
  assert.ok(Number(skewed.headers.get("X-HQ-Rev")) > preHome.revision);
  assert.ok(Number(skewed.headers.get("X-HQ-Unread")) > preHome.unread);

  // 3. Concurrent deactivation during API read fails closed with 401.
  const deactivateApiEnv = injectOnBatch(kit.env, 2, () =>
    deactivate(kit.env, orgAdmin, { id: memberId }),
  );
  const deniedApi = await postApi(
    deactivateApiEnv,
    member,
    "posts",
    { space: "commons", order: "activity" },
    { "x-hq-scope": memberDigest },
  );
  assert.equal(deniedApi.status, 401);

  // 4. Concurrent deactivation during SSR serves logged-out shell.
  const member2 = await colleague(kit, orgAdmin, "zhou@example.org", "周安");
  const member2Id = (await home(kit.env, member2)).me.id;
  const deactivateSsrEnv = injectOnBatch(kit.env, 2, () =>
    deactivate(kit.env, orgAdmin, { id: member2Id }),
  );
  const loggedOutDoc = await worker.fetch(
    new Request(`${kit.env.ORIGIN}/`, { headers: { cookie: `__Host-hq=${member2}` } }),
    deactivateSsrEnv,
  );
  assert.equal(loggedOutDoc.status, 200);
  const loggedOutStart = JSON.parse(
    (await loggedOutDoc.text()).match(
      /<script id="hq-start" type="application\/json">([\s\S]*?)<\/script>/,
    )?.[1] ?? "{}",
  ) as { home?: unknown; initial?: unknown };
  assert.equal(loggedOutStart.home, undefined);
  assert.equal(loggedOutStart.initial, undefined);

  // 5. Post-first unread pruning: acknowledging the Post brings unread to 0 cleanly.
  const latestHome = await home(kit.env, orgAdmin);
  await acknowledge(kit.env, orgAdmin, { post, through: latestHome.revision });
  assert.equal((await home(kit.env, orgAdmin)).unread, 0);
});
