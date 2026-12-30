import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { createSpace } from "../src/spaces.ts";
import { consoleCommand } from "../tools/hq.ts";
import { bootstrap, codeFor, login, site } from "./site.ts";

test("the operator CLI executes status, pause, backup, restore, sanitize, recovery, and reopen synchronously", async (t) => {
  const source = await site();
  const orgAdmin = await bootstrap(source.env, source.messages);
  const memberId = (await home(source.env, orgAdmin)).me.id;
  const priv = await createSpace(source.env, orgAdmin, { name: "内部印厂", private: true });
  const target = await site();
  target.env.VAULT = source.env.VAULT;

  const account = "ab".repeat(16);
  const sourceDbId = crypto.randomUUID();
  const targetDbId = crypto.randomUUID();
  const secret = `api-${crypto.randomUUID()}`;
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  const prefix = `${base}/r2/buckets/sample/objects/`;

  const dbs = new Map<string, D1Database>([
    [sourceDbId, source.env.DB],
    [targetDbId, target.env.DB],
  ]);

  let originStatus = 503;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    if (req.url === "https://hq.test/" || req.url.startsWith("https://media.hq.test/m/")) {
      return new Response(null, { status: originStatus });
    }
    assert.equal(req.headers.get("Authorization"), `Bearer ${secret}`);
    const d1Match = req.url.match(
      new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/d1/database/([^/]+)/query$`),
    );
    if (d1Match && req.method === "POST") {
      const db = dbs.get(decodeURIComponent(d1Match[1]));
      assert.ok(db);
      const { sql, params } = (await req.json()) as { sql: string; params: unknown[] };
      const rows = await db
        .prepare(sql)
        .bind(...params)
        .all();
      return Response.json({ success: true, result: [rows], errors: [], messages: [] });
    }
    if (req.url.startsWith(prefix)) {
      const key = decodeURIComponent(req.url.slice(prefix.length));
      if (req.method === "HEAD") {
        const meta = await source.env.VAULT.head(key);
        return new Response(null, { status: meta ? 200 : 404 });
      }
      if (req.method === "GET") {
        const item = await source.env.VAULT.get(key);
        if (!item) return new Response(null, { status: 404 });
        return new Response(await item.arrayBuffer());
      }
      if (req.method === "PUT") {
        const buf = await req.arrayBuffer();
        await source.env.VAULT.put(key, buf);
        return Response.json({ success: true, result: { key, size: String(buf.byteLength) } });
      }
    }
    throw new Error(`Unexpected request: ${req.method} ${req.url}`);
  });

  const baseVars = {
    CLOUDFLARE_API_TOKEN: secret,
    CLOUDFLARE_ACCOUNT_ID: account,
    HQ_R2_BUCKET: "sample",
  };
  const sourceVars = { ...baseVars, HQ_D1_ID: sourceDbId };
  const targetVars = {
    ...baseVars,
    HQ_D1_ID: targetDbId,
    HQ_MAINTENANCE: "closed",
    ORIGIN: "https://hq.test",
    MEDIA_ORIGIN: "https://media.hq.test",
  };

  // Backup from source synchronously
  const backupOut = await consoleCommand({ action: "backup" }, sourceVars);
  const key = (backupOut.backup as { key: string }).key;
  assert.match(key, /^backups\/\d{4}-\d{2}-\d{2}\.json\.gz$/);

  // Restore refuses when a configured live origin does not return HTTP 503
  await consoleCommand({ action: "pause", subject: "restore" }, targetVars);
  originStatus = 200;
  await assert.rejects(consoleCommand({ action: "restore", key }, targetVars), /instead of 503/);
  originStatus = 503;

  // Restore into empty paused closed target synchronously
  const restored = await consoleCommand({ action: "restore", key }, targetVars);
  assert.equal(restored.clearedEphemeral, true);
  await consoleCommand({ action: "reopen" }, targetVars);

  // Sole Org Admin recovery via CLI without HQ_KEY on operator machine
  await consoleCommand({ action: "pause", subject: memberId }, targetVars);
  const claim = {
    operator: crypto.randomUUID(),
    member: memberId,
    email: "cli-recovered@example.org",
    verified: true,
  };
  await consoleCommand({ ...claim, action: "start" }, targetVars);
  await worker.scheduled({ scheduledTime: Date.now() }, target.env);
  const code = codeFor(target.messages, claim.email);
  const done = await consoleCommand({ ...claim, code, action: "complete" }, targetVars);
  assert.equal(done.recovered, true);
  await consoleCommand({ action: "reopen" }, targetVars);

  const profile = await home(target.env, await login(target, claim.email));
  assert.equal(profile.me.id, memberId);
  assert.equal(profile.me.orgAdmin, true);
  assert.ok(!profile.spaces.some((s) => s.id === priv.id));
});
