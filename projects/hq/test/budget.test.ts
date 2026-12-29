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
import { publish } from "../src/posts.ts";
import { scopeDigest } from "../src/recognition.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { replyCardsSql } from "../src/view-index.ts";
import { opening } from "./post-data.ts";
import { bootstrap, colleague, site } from "./site.ts";

function countD1(env: Env) {
  let rtts = 0;
  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === "bind") {
          return (...args: unknown[]) => wrapStmt(target.bind(...args));
        }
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
      if (prop === "batch") {
        return (stmts: D1PreparedStatement[]) => {
          rtts++;
          return target.batch(stmts);
        };
      }
      if (prop === "exec") {
        return (sql: string) => {
          rtts++;
          return target.exec(sql);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    env: { ...env, DB: db },
    reset() {
      rtts = 0;
    },
    get rtts() {
      return rtts;
    },
  };
}

// Performance budget: keep Worker bundle lean and free of runtime pinyin-pro bloat.
test("build output and dependencies stay within the bundle budget", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.["pinyin-pro"], undefined);
  assert.equal(pkg.devDependencies?.["pinyin-pro"], undefined);

  // Sanity-check compact write-time pinyin dictionary (ordinary, single & compound surnames).
  const keys = nameKeys("单于", "林川");
  assert.ok(keys.includes("chanyu"));
  assert.ok(keys.includes("cy"));
  assert.ok(keys.includes("linchuan"));
  assert.ok(keys.includes("lc"));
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
  assert.ok(existsSync(workerAssets), "Missing Worker bundle/assets");
  const pinyinChunk = readdirSync(workerAssets).find((f) => /^pinyin-.*\.js$/.test(f));
  assert.ok(pinyinChunk, "Missing lazy pinyin chunk in Worker bundle/assets");
  const pinyinSize = statSync(join(workerAssets, pinyinChunk)).size;
  assert.ok(pinyinSize <= 45_000, `Worker pinyin chunk exceeded 45 KB budget: ${pinyinSize}`);
  const clientAssets = join(rootDir, "assets/assets");
  assert.ok(existsSync(clientAssets), "Missing client assets/assets");
  const appCss = readdirSync(clientAssets).find((f) => /^app-.*\.css$/.test(f));
  assert.ok(appCss, "Missing cold app-*.css in client assets");
  const appCssSize = statSync(join(clientAssets, appCss)).size;
  assert.ok(appCssSize <= 42_000, `Cold app.css exceeded 42 KB budget: ${appCssSize}`);
  // Cold index.html must load only app-*.css and never eagerly preload shared/reading/viewer CSS.
  const indexHtml = readFileSync(join(rootDir, "assets/index.html"), "utf8");
  const coldStylesheets = [...indexHtml.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert.equal(
    coldStylesheets.length,
    1,
    `Expected exactly 1 cold stylesheet in index.html, got: ${JSON.stringify(coldStylesheets)}`,
  );
  assert.match(coldStylesheets[0], /^\/assets\/app-.*\.css$/);
  assert.doesNotMatch(indexHtml, /\/assets\/shared-.*\.js/);
});

// Performance budget: zero full-table SCAN records on hot queries.
test("hot read queries avoid full-table SCAN records in EXPLAIN QUERY PLAN", async () => {
  const { env, messages } = await site();
  const token = await bootstrap(env, messages);
  const { post } = await publish(env, token, { ...opening("首帖内容"), title: "预算检查" });
  await publish(env, token, { ...opening("第一条回复"), post });
  await folder(env, token, { space: "commons", name: "资料夹" });
  const now = Date.now();

  const queries: { name: string; sql: string; args: unknown[] }[] = [
    {
      name: "posts listing",
      sql: `SELECT p.id, e.id FROM current p
        LEFT JOIN current e ON e.kind='entry' AND e.post=p.id AND e.seq_num=1 AND e.trashed=0
        LEFT JOIN current m ON m.kind='member' AND m.id=e.author
        WHERE p.kind='post' AND p.space=? AND p.trashed=0`,
      args: ["commons"],
    },
    {
      name: "posts reply aggregation",
      sql: `SELECT post, count(*) AS n, max(published) AS activity
        FROM current WHERE kind='entry' AND space=? AND trashed=0 AND seq_num>1
        GROUP BY post`,
      args: ["commons"],
    },
    {
      name: "readPost index",
      sql: `SELECT id, seq_num AS seq FROM current
        WHERE kind IN ('entry','anchor') AND post=? ORDER BY seq_num`,
      args: [post],
    },
    {
      name: "readPost entries",
      sql: `SELECT data FROM current WHERE kind='entry' AND post=? AND trashed=0 ORDER BY seq_num LIMIT 31`,
      args: [post],
    },
    {
      name: "readPost reactions",
      sql: "SELECT data FROM current WHERE kind='reaction' AND post=?",
      args: [post],
    },
    {
      name: "readPost handles",
      sql: "SELECT data FROM current WHERE kind='handle' AND post=? AND sub_kind='attachment'",
      args: [post],
    },
    {
      name: "drive listing",
      sql: `SELECT data FROM current WHERE kind='item' AND space=? AND coalesce(parent,'')=?
        AND removed IS NULL ORDER BY sub_kind DESC, item_name, id`,
      args: ["commons", ""],
    },
    {
      name: "directory active members",
      sql: "SELECT data FROM current WHERE kind='member' AND active=1",
      args: [],
    },
    {
      name: "myPosts authored openings",
      sql: `SELECT p.id FROM current s
        JOIN current m ON m.kind='member' AND m.id=s.member_ref
        JOIN current e ON e.kind='entry' AND e.author=m.id AND e.seq_num=1 AND e.trashed=0
        JOIN current p ON p.kind='post' AND p.id=e.post AND p.trashed=0
        WHERE s.kind='session' AND s.id=? AND s.expires>? AND m.active=1`,
      args: [token, now],
    },
  ];
  const cards = replyCardsSql(post);
  queries.push({ name: "replyCards", sql: cards.sql, args: [...cards.args] });

  for (const q of queries) {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${q.sql}`)
      .bind(...q.args)
      .all<{ detail: string }>();
    const scans = plan.results.filter((r) => /\bSCAN\b.*\brecords\b/i.test(r.detail));
    assert.deepEqual(
      scans,
      [],
      `Expected zero SCAN records for ${q.name}, got: ${JSON.stringify(plan.results)}`,
    );
  }

  // Verify the exact production UNREAD_COUNT_SQL executes with zero SCAN records.
  const unreadStmt = unreadCountSql(env.DB, token, now);
  assert.ok((await unreadStmt.first<{ n: number }>()) !== null);
  const unreadPlan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${UNREAD_COUNT_SQL}`)
    .bind(token, now)
    .all<{ detail: string }>();
  assert.deepEqual(
    unreadPlan.results.filter((r) => /\bSCAN\b.*\brecords\b/i.test(r.detail)),
    [],
    `Unexpected SCAN records in production UNREAD_COUNT_SQL: ${JSON.stringify(unreadPlan.results)}`,
  );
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
  // Realistic multi-reply thread with replyTo, mentions, citations, Drive reference, and web URL.
  const r1 = await publish(kit.env, member, {
    operation: crypto.randomUUID(),
    space: "commons",
    blocks: [
      {
        id: crypto.randomUUID(),
        type: "prose",
        schemaVersion: 1,
        data: [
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
        ],
      },
      {
        id: crypto.randomUUID(),
        type: "reference",
        schemaVersion: 1,
        data: { kind: "folder", target: dirItem.id },
      },
    ],
    post,
    replyTo: firstEntry,
  });
  await publish(kit.env, orgAdmin, { ...opening("跟进结论"), post, replyTo: r1.entry });

  // Verify write-time Entry.meta avoids transferring full prose blocks in replyCardsSql.
  const cardQuery = replyCardsSql(post);
  const cardRows = (
    await kit.env.DB.prepare(cardQuery.sql)
      .bind(...cardQuery.args)
      .all<{ id: string; meta: string | null; blocks: string | null }>()
  ).results;
  assert.equal(cardRows.length, 2);
  assert.ok(
    cardRows.every((row) => row.blocks === null),
    `Expected replyCardsSql to omit prose blocks, got: ${JSON.stringify(cardRows)}`,
  );

  // Wrap ASSETS so /assets/runtime-12345678.js resolves deterministically in unit tests.
  const baseEnv: Env = {
    ...kit.env,
    ASSETS: {
      async fetch(input: RequestInfo | URL) {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.pathname.startsWith("/assets/")) {
          return new Response("export {};", {
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        }
        return kit.env.ASSETS.fetch(input);
      },
    } as Fetcher,
  };

  const metered = countD1(baseEnv);
  const api = async (name: string, body: unknown, headers: Record<string, string> = {}) => {
    metered.reset();
    const res = await worker.fetch(
      new Request(`${baseEnv.ORIGIN}/api/${name}`, {
        method: "POST",
        headers: {
          origin: baseEnv.ORIGIN,
          cookie: `__Host-hq=${orgAdmin}`,
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      metered.env,
    );
    return { res, rtts: metered.rtts };
  };

  // 1. Hashed static assets bypass D1 on both ORIGIN and MEDIA_ORIGIN when open,
  //    and still return 503 under a closed deployment fence.
  for (const origin of [baseEnv.ORIGIN, baseEnv.MEDIA_ORIGIN]) {
    metered.reset();
    const res = await worker.fetch(
      new Request(`${origin}/assets/runtime-12345678.js`),
      metered.env,
    );
    assert.equal(res.status, 200);
    assert.equal(metered.rtts, 0, `Static asset on ${origin} must not hit D1`);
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
  const h = await api("home", {});
  assert.equal(h.res.status, 200);
  assert.ok(h.rtts <= 1, `home expected <=1 RTT, got ${h.rtts}`);

  const u = await api("unread", {});
  assert.equal(u.res.status, 200);
  assert.ok(u.rtts <= 1, `unread expected <=1 RTT, got ${u.rtts}`);

  const p = await api("posts", { space: "commons", order: "activity" });
  assert.equal(p.res.status, 200);
  assert.ok(p.rtts <= 2, `posts expected <=2 RTTs, got ${p.rtts}`);

  const rOld = await api("readPost", { id: post, order: "oldest" });
  assert.equal(rOld.res.status, 200);
  assert.ok(rOld.rtts <= 2, `readPost(oldest) expected <=2 RTTs, got ${rOld.rtts}`);

  const rGrp = await api("readPost", { id: post, order: "grouped" });
  assert.equal(rGrp.res.status, 200);
  assert.ok(rGrp.rtts <= 3, `readPost(grouped) expected <=3 RTTs, got ${rGrp.rtts}`);

  const rTbl = await api("readPost", { id: post, view: "table", filter: "协作" });
  assert.equal(rTbl.res.status, 200);
  assert.ok(rTbl.rtts <= 4, `readPost(table) expected <=4 RTTs, got ${rTbl.rtts}`);

  const rGal = await api("readPost", { id: post, view: "gallery" });
  assert.equal(rGal.res.status, 200);
  assert.ok(rGal.rtts <= 4, `readPost(gallery) expected <=4 RTTs, got ${rGal.rtts}`);

  const d = await api("drive", { space: "commons" });
  assert.equal(d.res.status, 200);
  assert.ok(d.rtts <= 2, `drive expected <=2 RTTs, got ${d.rtts}`);

  const dir = await api("directory", {});
  assert.equal(dir.res.status, 200);
  assert.ok(dir.rtts <= 1, `directory expected <=1 RTT, got ${dir.rtts}`);

  // 3. Cold GET / embeds SSR home + initial posts JSON directly in the document.
  const doc = await worker.fetch(
    new Request(`${baseEnv.ORIGIN}/`, { headers: { cookie: `__Host-hq=${orgAdmin}` } }),
    baseEnv,
  );
  assert.equal(doc.status, 200);
  const html = await doc.text();
  const embedded = html.match(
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

  // 4. Piggybacked X-HQ-Scope detects Space scope changes immediately without leaking names.
  const currentHome = await home(kit.env, orgAdmin);
  const digest = scopeDigest(currentHome.me, currentHome.spaces);
  const matched = await api(
    "posts",
    { space: "commons", order: "activity" },
    { "X-HQ-Scope": digest },
  );
  assert.equal(matched.res.headers.get("X-HQ-Scope"), "match");
  assert.equal(matched.res.headers.get("X-HQ-Unread"), "1");
  assert.ok(Number(matched.res.headers.get("X-HQ-Rev")) >= currentHome.revision);

  const secret = await createSpace(kit.env, member, { name: "内部项目", private: true });
  await membership(kit.env, member, { id: secret.id, member: currentHome.me.id, add: true });
  const changed = await api(
    "posts",
    { space: "commons", order: "activity" },
    { "X-HQ-Scope": digest },
  );
  assert.equal(changed.res.headers.get("X-HQ-Scope"), "changed");
  assert.doesNotMatch(changed.res.headers.get("X-HQ-Scope") ?? "", /内部项目/);
});

// Deterministic concurrency & fail-closed revocation race tests for SSR and X-HQ-Scope.
test("SSR hydration and X-HQ-Scope fail closed across concurrent revocation and revision skew", async () => {
  const kit = await site();
  const orgAdmin = await bootstrap(kit.env, kit.messages);
  const member = await colleague(kit, orgAdmin);
  const memberId = (await home(kit.env, member)).me.id;
  const { post } = await publish(kit.env, orgAdmin, { ...opening("竞态测试"), title: "竞态主帖" });

  // Helper that intercepts the Nth DB.batch call to inject a concurrent mutation mid-request.
  function injectOnBatch(env: Env, targetBatch: number, hook: () => Promise<void>): Env {
    let calls = 0;
    const db = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            calls++;
            if (calls === targetBatch) await hook();
            return target.batch(stmts);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return { ...env, DB: db };
  }

  // 1. Concurrent Space revocation between SSR home() and runInitial() must not leak the Space.
  const secret = await createSpace(kit.env, orgAdmin, { name: "撤权测试空间", private: true });
  await membership(kit.env, orgAdmin, { id: secret.id, member: memberId, add: true });
  const ssrRevokeEnv = injectOnBatch(kit.env, 2, async () => {
    await membership(kit.env, orgAdmin, { id: secret.id, member: memberId, add: false });
  });
  const revokedDoc = await worker.fetch(
    new Request(`${kit.env.ORIGIN}/s/${secret.id}`, {
      headers: { cookie: `__Host-hq=${member}` },
    }),
    ssrRevokeEnv,
  );
  assert.equal(revokedDoc.status, 200);
  const revokedHtml = await revokedDoc.text();
  assert.doesNotMatch(revokedHtml, /撤权测试空间/);

  // 2. Concurrent write advancing revision between home() and posts() aligns X-HQ-Rev & X-HQ-Unread.
  const preHome = await home(kit.env, member);
  const memberDigest = scopeDigest(preHome.me, preHome.spaces);
  const skewEnv = injectOnBatch(kit.env, 2, async () => {
    await publish(kit.env, orgAdmin, { ...opening("并发新回复"), post });
  });
  const skewed = await worker.fetch(
    new Request(`${kit.env.ORIGIN}/api/posts`, {
      method: "POST",
      headers: {
        origin: kit.env.ORIGIN,
        cookie: `__Host-hq=${member}`,
        "content-type": "application/json",
        "x-hq-scope": memberDigest,
      },
      body: JSON.stringify({ space: "commons", order: "activity" }),
    }),
    skewEnv,
  );
  assert.equal(skewed.status, 200);
  assert.equal(skewed.headers.get("X-HQ-Scope"), "match");
  assert.ok(Number(skewed.headers.get("X-HQ-Rev")) > preHome.revision);
  assert.ok(Number(skewed.headers.get("X-HQ-Unread")) > preHome.unread);

  // 3. Concurrent deactivation between op.run() and concurrent home() fails closed with 401.
  const deactivateApiEnv = injectOnBatch(kit.env, 2, async () => {
    await deactivate(kit.env, orgAdmin, { id: memberId });
  });
  const deniedApi = await worker.fetch(
    new Request(`${kit.env.ORIGIN}/api/posts`, {
      method: "POST",
      headers: {
        origin: kit.env.ORIGIN,
        cookie: `__Host-hq=${member}`,
        "content-type": "application/json",
        "x-hq-scope": memberDigest,
      },
      body: JSON.stringify({ space: "commons", order: "activity" }),
    }),
    deactivateApiEnv,
  );
  assert.equal(deniedApi.status, 401);

  // 4. Concurrent deactivation between SSR home() and runInitial() serves logged-out shell.
  const member2 = await colleague(kit, orgAdmin, "zhou@example.org", "周安");
  const member2Id = (await home(kit.env, member2)).me.id;
  const deactivateSsrEnv = injectOnBatch(kit.env, 2, async () => {
    await deactivate(kit.env, orgAdmin, { id: member2Id });
  });
  const loggedOutDoc = await worker.fetch(
    new Request(`${kit.env.ORIGIN}/`, { headers: { cookie: `__Host-hq=${member2}` } }),
    deactivateSsrEnv,
  );
  assert.equal(loggedOutDoc.status, 200);
  const loggedOutHtml = await loggedOutDoc.text();
  const loggedOutStart = JSON.parse(
    loggedOutHtml.match(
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
