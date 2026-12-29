import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Snapshot, snapshot } from "../src/operations/backup.ts";
import { pause, reopen } from "../src/operations/control.ts";
import { checkpoint, restoreSnapshot } from "../src/operations/recovery.ts";
import { saveCold } from "../tools/cold.ts";
import { consoleCommand } from "../tools/hq.ts";
import { bootstrap, login, site } from "./site.ts";

// https://developers.cloudflare.com/api/d1/methods/query/
// https://developers.cloudflare.com/api/r2/objects/methods/get/
// The documented token and envelopes wrap real, isolated D1 and R2 data.
test("the console exports a current snapshot with a local-only key and verifies it offline", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hq-console-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "backup.hqc");
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const before = await snapshot(env);
  assert.ok(before);
  const key = randomBytes(32).toString("base64");
  const account = "ab".repeat(16);
  const db = crypto.randomUUID();
  const secret = `api-${crypto.randomUUID()}`;
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  const prefix = `${base}/r2/buckets/sample/objects/`;
  const vars = {
    CLOUDFLARE_API_TOKEN: secret,
    CLOUDFLARE_ACCOUNT_ID: account,
    HQ_D1_ID: db,
    HQ_R2_BUCKET: "sample",
    HQ_COLD_KEY: key,
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    const body = await req.text();
    assert.ok(!JSON.stringify([req.url, ...req.headers, body]).includes(key));
    assert.equal(req.headers.get("Authorization"), `Bearer ${secret}`);
    if (req.url === `${base}/d1/database/${db}/query` && req.method === "POST") {
      const { sql, params } = JSON.parse(body);
      const rows = await env.DB.prepare(sql)
        .bind(...params)
        .all();
      return Response.json({ success: true, result: [rows], errors: [], messages: [] });
    }
    if (req.url.startsWith(prefix) && req.method === "GET") {
      const item = await env.VAULT.get(decodeURIComponent(req.url.slice(prefix.length)));
      if (item) return new Response(await item.arrayBuffer());
    }
    throw new Error("Undocumented request");
  });
  const receipt = await consoleCommand({ action: "export", id: before.id, file }, vars);
  assert.deepEqual(receipt, before);
  assert.deepEqual(await consoleCommand({ action: "check", file }, { HQ_COLD_KEY: key }), before);
  await assert.rejects(
    consoleCommand({ action: "export", id: crypto.randomUUID(), file: join(dir, "invalid") }, vars),
    /available/,
  );
});

// https://developers.cloudflare.com/api/r2/objects/methods/put/
// Stage separately from the online export. The logical restore must actually consume the staged files.
test("the console stages a cold file under fresh keys for an isolated restore", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hq-stage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "copy.hqc");
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const before = await snapshot(env);
  assert.ok(before);
  const key = randomBytes(32);
  await saveCold(
    file,
    key,
    before,
    async (name) => (await (await env.VAULT.get(name))?.text()) ?? "",
  );
  await pause(env, { incident: "transfer" });
  const proof = await checkpoint(env);
  const target = await site();
  target.env.VAULT = env.VAULT;
  await pause(target.env, { incident: "restore" });
  const account = "9b".repeat(16);
  const prefix = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/sample/objects/cold/`;
  const vars = {
    HQ_D1_ID: crypto.randomUUID(),
    CLOUDFLARE_API_TOKEN: "operator-token",
    CLOUDFLARE_ACCOUNT_ID: account,
    HQ_R2_BUCKET: "sample",
    HQ_COLD_KEY: key.toString("base64"),
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    if (!req.url.startsWith(prefix))
      throw new Error("Staging must write only to the isolated cold prefix");
    assert.equal(req.method, "PUT");
    const name = `cold/${decodeURIComponent(req.url.slice(prefix.length))}`;
    const data = await req.text();
    const stored = await env.VAULT.put(name, data);
    assert.ok(stored);
    return Response.json({
      success: true,
      result: {
        key: stored.key,
        size: String(stored.size),
        etag: stored.etag,
        uploaded: stored.uploaded.toISOString(),
      },
      errors: [],
      messages: [],
    });
  });
  const source = await consoleCommand({ action: "stage", file }, vars);
  assert.ok(source && "key" in source && typeof source.key === "string");
  assert.notEqual(source.key, before.key);
  await restoreSnapshot(target.env, source as Snapshot, proof);
  await reopen(target.env);
  await login(target, env.OWNER);
});
