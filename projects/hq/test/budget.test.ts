import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import { acknowledge, UNREAD_COUNT_SQL, unreadCountSql } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { CHILDREN_SQL, folder } from "../src/drive.ts";
import worker from "../src/index.ts";
import { PERMIT_SQL } from "../src/media.ts";
import { deactivate } from "../src/members.ts";
import { nameKeys } from "../src/pinyin.ts";
import { publish, revise } from "../src/posts.ts";
import { scopeDigest } from "../src/recognition.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { erase } from "../src/trash.ts";
import { replySummarySql } from "../src/view-index.ts";
import { opening, para, prose, referenceBlock, web } from "./post-data.ts";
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

// #160 Acceptance Criteria #9 & #11: pdfjs-dist and pinyin-pro absent; no pdf.html in build output.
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

// #160 Acceptance Criterion #10: EXPLAIN QUERY PLAN confirms zero full-table scans on hot queries.
test("hot read queries avoid full-table SCAN on data tables in EXPLAIN QUERY PLAN", async () => {
  const { env, admin: token } = await org();
  const { post } = await publish(env, token, { ...opening("首帖内容"), title: "查询计划" });
  await publish(env, token, { ...opening("第一条回复"), post });
  await folder(env, token, { space: "commons", name: "资料夹" });
  const now = Date.now();
  const summary = replySummarySql(post);

  const indexedTables =
    /\bSCAN\s+(?:posts|entries|entry_anchors|entry_editions|reactions|read_states|alerts|notices|handles|drive_items|trash_posts|trash_items|sessions|media_sessions|upload_transfers|members)\b/i;

  const queries: [string, string, unknown[]][] = [
    [
      "Space Post listing",
      `SELECT p.id, e.id FROM posts p
       LEFT JOIN entries e ON e.post_id = p.id AND e.seq = 1 AND e.trashed = 0
       LEFT JOIN members m ON m.id = e.author_id
       WHERE p.space_id = ? AND p.trashed = 0`,
      ["commons"],
    ],
    [
      "Space Post reply aggregation",
      `SELECT post_id, count(*) AS n, max(published_at) AS activity FROM entries
       WHERE space_id = ? AND trashed = 0 AND seq > 1 GROUP BY post_id`,
      ["commons"],
    ],
    [
      "Post discussion index",
      `SELECT id, seq FROM entries WHERE post_id = ?
       UNION ALL SELECT id, seq FROM entry_anchors WHERE post_id = ? ORDER BY seq`,
      [post, post],
    ],
    [
      "Post discussion entries",
      "SELECT id FROM entries WHERE post_id = ? AND trashed = 0 ORDER BY seq LIMIT 31",
      [post],
    ],
    ["Post reactions", "SELECT entry_id FROM reactions WHERE post_id = ?", [post]],
    ["Post handles", "SELECT id FROM handles WHERE post_id = ? AND kind = 'attachment'", [post]],
    ["Post Gallery & Table", summary.sql, [...summary.args]],
    ["Drive folder listing", CHILDREN_SQL, ["commons", ""]],
    ["Media authorization", PERMIT_SQL, ["fake-media-cookie", now, "fake-handle"]],
    ["Unread alerts", UNREAD_COUNT_SQL, [token, now]],
    [
      "Expired Trash posts sweep",
      "SELECT id FROM trash_posts WHERE expires_at <= ? ORDER BY expires_at LIMIT 20",
      [now],
    ],
    [
      "Expired Trash items sweep",
      "SELECT id FROM trash_items WHERE expires_at <= ? ORDER BY expires_at LIMIT 20",
      [now],
    ],
    [
      "My Posts",
      `SELECT p.id FROM sessions s
       JOIN members m ON m.id = s.member_id
       JOIN entries e ON e.author_id = m.id AND e.seq = 1 AND e.trashed = 0
       JOIN posts p ON p.id = e.post_id AND p.trashed = 0
       WHERE s.id = ? AND s.expires_at > ? AND m.active = 1`,
      [token, now],
    ],
  ];

  assert.ok((await unreadCountSql(env.DB, token, now).first<{ n: number }>()) !== null);
  for (const [name, sql, args] of queries) {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...args)
      .all<{ detail: string }>();
    const scans = plan.results.filter((r) => indexedTables.test(r.detail));
    assert.deepEqual(
      scans,
      [],
      `Unexpected table SCAN for ${name}: ${JSON.stringify(plan.results)}`,
    );
  }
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
  await folder(env, orgAdmin, { space: secret.id, name: "绝密文件夹" });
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

  // Acknowledging the Post brings unread to 0 cleanly.
  const latestHome = await home(env, orgAdmin);
  await acknowledge(env, orgAdmin, { post, through: latestHome.revision });
  assert.equal((await home(env, orgAdmin)).unread, 0);
});
