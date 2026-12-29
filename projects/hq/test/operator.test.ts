import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { invite } from "../src/invitations.ts";
import { snapshot } from "../src/operations/backup.ts";
import { pause, reopen } from "../src/operations/control.ts";
import { checkpoint, restoreSnapshot } from "../src/operations/recovery.ts";
import { publish } from "../src/posts.ts";
import { erase } from "../src/trash.ts";
import { consoleAction, type Query, request, result, suspend } from "../tools/operator.ts";
import { opening } from "./post-data.ts";
import { bootstrap, codeFor, colleague, login, site } from "./site.ts";

// #107, https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/
// Use the operator client and local D1 in place of a live account's query transport.
test("a fenced operator can request a usable checkpoint without a public endpoint", async () => {
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const copy = await snapshot(env);
  assert.ok(copy);
  await pause(env, { incident: "transfer" });
  const query: Query = async (sql, args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const id = await request(query, { action: "checkpoint" }, "closed");
  await worker.scheduled({ scheduledTime: Date.now() }, { ...env, MAINTENANCE: "closed" });
  const receipt = await result(query, id);
  assert.equal(receipt.state, "done");
  const dest = await site();
  dest.env.VAULT = env.VAULT;
  await pause(dest.env, { incident: "restore" });
  await restoreSnapshot(dest.env, copy, receipt.output.proof);
  await reopen(dest.env);
});

// #107. Return an actionable refusal to the operator, without echoing sensitive input.
test("restore commands explain a missing checkpoint and can proceed with valid proof", async () => {
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const copy = await snapshot(env);
  assert.ok(copy);
  await pause(env, { incident: "transfer" });
  const proof = await checkpoint(env);
  const dest = await site();
  dest.env.VAULT = env.VAULT;
  await pause(dest.env, { incident: "restore" });
  const query: Query = async (sql, args) =>
    (
      await dest.env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const send = async (input: object) => {
    const id = await request(query, input, "closed");
    await worker.scheduled({ scheduledTime: Date.now() }, { ...dest.env, MAINTENANCE: "closed" });
    return result(query, id);
  };
  const wrong = crypto.randomUUID();
  const failed = await send({ action: "restore", source: copy, proof: wrong });
  assert.equal(failed.state, "failed");
  assert.match(failed.output.error, /checkpoint.*paused source/i);
  assert.equal(JSON.stringify(failed).includes(wrong), false);
  const restored = await send({ action: "restore", source: copy, proof });
  assert.equal(restored.state, "done");
  assert.equal((await send({ action: "reopen" })).state, "done");
  await login(dest, env.OWNER);
});

// #107. Authorized operators can suspend the application immediately and conduct verified recovery.
test("operator commands recover a missing sole inbox and keep mailbox and code out of receipts", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const member = (await home(env, orgAdmin)).me.id;
  const query: Query = async (sql, args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  await suspend(query, member);
  await assert.rejects(home(env, orgAdmin), /暂停/);
  const send = async (input: object) => {
    const id = await request(query, input, "open");
    await worker.scheduled({ scheduledTime: Date.now() }, env);
    const receipt = await result(query, id);
    assert.equal(receipt.state, "done");
    return JSON.stringify(receipt);
  };
  const email = "restored@example.org";
  const account = { operator: crypto.randomUUID(), member, email, verified: true };
  const first = await send({ ...account, action: "start" });
  const code = codeFor(messages, email);
  const last = await send({ ...account, code, action: "complete" });
  for (const value of [email, code]) assert.ok(!(first + last).includes(value));
  await send({ action: "reopen" });
  assert.equal((await home(env, await login(source, email))).me.id, member);
});

// #107. Operator intent must be current for the specific suspension.
test("a fresh incident cancels older commands before verified revocation", async () => {
  const source = await site();
  const { env, messages } = source;
  const lead = await bootstrap(env, messages);
  const guest = await colleague(source, lead);
  const member = (await home(env, guest)).me.id;
  const orgAdmin = (await home(env, lead)).me.id;
  const query: Query = async (sql, args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const tick = () => worker.scheduled({ scheduledTime: Date.now() }, env);
  const command = { action: "revoke", orgAdmin, verified: true };
  const stale = await request(query, command, "open");
  await suspend(query, member);
  await tick();
  const cancelled = await result(query, stale);
  assert.equal(cancelled.state, "failed");
  assert.match(cancelled.output.error, /expired|incident/i);
  const id = await request(query, command, "open");
  await tick();
  const revoked = await result(query, id);
  assert.equal(revoked.state, "done");
  assert.equal(revoked.output.subject, member);
  await reopen(env);
  await assert.rejects(home(env, guest));
});

// #107. A Member can write normally while the backup is still being exported.
// https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#put
test("on-demand snapshots stay at one cutoff while collaboration continues", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  await publish(env, orgAdmin, opening("导出之前"));
  const query: Query = async (sql, args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const id = await request(query, { action: "snapshot" }, "open");
  let written = false;
  const VAULT = new Proxy(env.VAULT, {
    get(bucket, key) {
      if (key === "put")
        return async (...args: Parameters<R2Bucket["put"]>) => {
          const outcome = await bucket.put(...args);
          if (!written) {
            written = true;
            await publish(env, orgAdmin, opening("导出之后"));
          }
          return outcome;
        };
      const prop = Reflect.get(bucket, key);
      return typeof prop === "function" ? prop.bind(bucket) : prop;
    },
  });
  await worker.scheduled({ scheduledTime: Date.now() }, { ...env, VAULT });
  const receipt = await result(query, id);
  assert.equal(receipt.state, "done");
  assert.equal(written, true);
  const info = await (await env.VAULT.get(receipt.output.source.key))?.json<{
    parts: { key: string }[];
  }>();
  assert.ok(info);
  const parts = await Promise.all(
    info.parts.map(async (part) => (await env.VAULT.get(part.key))?.text()),
  );
  assert.match(parts.join(""), /导出之前/);
  assert.doesNotMatch(parts.join(""), /导出之后/);
});

// #107. A cancellation that wins during manifest publication must change the operator receipt.
test("an erased export cannot be handed off with a success receipt", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const head = await publish(env, orgAdmin, opening("临时文件"));
  const query: Query = async (sql, args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const id = await request(query, { action: "snapshot" }, "open");
  const VAULT = new Proxy(env.VAULT, {
    get(bucket, key) {
      if (key === "put")
        return async (...args: Parameters<R2Bucket["put"]>) => {
          const outcome = await bucket.put(...args);
          if (args[0].endsWith("/manifest.json"))
            await erase(env, orgAdmin, {
              id: head.post,
              kind: "post",
              confirm: true,
              fromTrash: false,
            });
          return outcome;
        };
      const prop = Reflect.get(bucket, key);
      return typeof prop === "function" ? prop.bind(bucket) : prop;
    },
  });
  await worker.scheduled({ scheduledTime: Date.now() }, { ...env, VAULT });
  const receipt = await result(query, id);
  assert.equal(receipt.state, "failed");
  assert.match(receipt.output.error, /cancelled/i);
  assert.equal(receipt.output.source, undefined);
});

// #107. Operators must know which command is safe, without retrieving private records.
test("the console distinguishes suspension from approval and lists only ready backups", async () => {
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const copy = await snapshot(env);
  assert.ok(copy);
  const query: Query = async (sql, args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const read = () => consoleAction(query, { action: "status" }, "open");
  assert.equal((await read()).paused, false);
  await consoleAction(query, { action: "pause", subject: "transfer" }, "open");
  const status = await read();
  assert.equal(status.paused, true);
  assert.equal(status.incident, "transfer");
  assert.equal(status.canReopen, false);
  const list = await consoleAction(query, { action: "catalog" }, "open");
  assert.deepEqual(list.sources, [copy]);
  assert.doesNotMatch(JSON.stringify([status, list]), /李文|example.org/);
});

// #101. Restrict the investigation to governance records after the last checked revision.
test("the operator console limits an investigation to the requested audit interval", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const query: Query = async (sql, args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const mark = await consoleAction(query, { action: "status" }, "open");
  const link = await invite(env, orgAdmin, { note: "不要外传" });
  const events = await consoleAction(query, { action: "audit", after: mark.revision }, "open");
  assert.ok(Array.isArray(events.records));
  assert.deepEqual(
    events.records.map((row) => row.action),
    ["invite"],
  );
  assert.ok(!JSON.stringify(events).includes(link.id));
  assert.doesNotMatch(JSON.stringify(events), /不要外传|example.org/);
});
