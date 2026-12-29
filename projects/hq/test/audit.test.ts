import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { invite, revoke } from "../src/invitations.ts";
import { inspectLedger } from "../src/ledger.ts";
import { setOrgAdmin } from "../src/members.ts";
import { audit } from "../src/operations/audit.ts";
import { pause } from "../src/operations/control.ts";
import { checkpoint } from "../src/operations/recovery.ts";
import { pin, publish } from "../src/posts.ts";
import {
  archive,
  createSpace,
  dispose,
  leave,
  makePrivate,
  manager,
  membership,
} from "../src/spaces.ts";
import { erase, trash } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { afterBatch, bootstrap, colleague, noWrites, site } from "./site.ts";

// #101 event inventory. The operator alone gets audit records.
test("first admission and invitation governance leave recoverable metadata only", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const issued = await invite(env, orgAdmin, { email: "visitor@example.org", note: "本周来访" });
  await revoke(env, orgAdmin, issued.id);
  const report = await audit(env);
  assert.deepEqual(
    report.map((row) => row.action),
    ["admit", "promote", "invite", "revoke"],
  );
  const [first, promotion, invitation] = report;
  assert.ok(first.revision > 0);
  assert.equal(promotion.revision, first.revision);
  assert.equal(first.target, invitation.actor);
  assert.notEqual(invitation.target, new URL(issued.link).pathname.split("/").at(-1));
  assert.doesNotMatch(JSON.stringify(report), /李文|example.org|来访|https:|验证码/);
});

// #107 Ledger. Two independent grants sharing one R2 head must both be recoverable.
test("ledger inspection accounts for both grants under head contention", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const a = (await home(env, await colleague(setup, orgAdmin))).me.id;
  const b = (await home(env, await colleague(setup, orgAdmin, "sun@example.org", "孙明"))).me.id;
  await Promise.all([a, b].map((id) => setOrgAdmin(env, orgAdmin, { id, orgAdmin: true })));
  const report = await inspectLedger(env);
  assert.deepEqual(report.pending, []);
  const subjects = report.committed.flatMap((change) => change.effects.map((e) => e.subject));
  assert.deepEqual(subjects.sort(), [a, b].sort());
  assert.ok(report.committed[0].revision < report.committed[1].revision);
  assert.doesNotMatch(JSON.stringify(report), /孙明|example.org|李澄|李文/);
});

// #101. Private disposal by its own Space Manager leaves no Organization audit.
test("disposal drops scoped audit and only open disposal survives in the Organization", async () => {
  const { env, messages } = await site();
  const first = await bootstrap(env, messages);
  const open = await createSpace(env, first, { name: "影展" });
  const privateSpace = await createSpace(env, first, { name: "筹款", private: true });
  for (const room of [open, privateSpace]) {
    await assert.rejects(dispose(env, first, { ...room, blind: false, confirm: true }));
    await archive(env, first, { ...room, archive: true });
    await assert.rejects(dispose(env, first, { ...room, blind: false, confirm: false }));
    await dispose(env, first, { ...room, blind: false, confirm: true });
  }
  const rows = await audit(env);
  assert.ok(!JSON.stringify(rows).includes(privateSpace.id));
  assert.deepEqual(
    rows.filter((r) => r.target === open.id).map((r) => r.action),
    ["dispose-open"],
  );
  assert.ok(!rows.some((r) => r.space === open.id));
});

// #107 backup step 3. Drop the response after the real D1 transaction commits.
// https://developers.cloudflare.com/d1/worker-api/d1-database/#batch
test("lost D1 commit responses reconcile against authoritative revision evidence", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const id = (await home(env, member)).me.id;
  const fault = afterBatch(env, () => {
    throw new Error("Response lost");
  });
  await setOrgAdmin(fault, orgAdmin, { id, orgAdmin: true });
  await setOrgAdmin(env, orgAdmin, { id, orgAdmin: true });
  const report = await inspectLedger(env);
  assert.equal(report.pending.length, 0);
  assert.equal(report.committed.length, 1);
  const [proof] = report.committed;
  const grants = (await audit(env)).filter((a) => a.action === "promote" && a.target === id);
  assert.equal(grants.length, 1);
  assert.equal(grants[0].revision, proof.revision);
});

// #107 step 4. The next sweep can verify the commit independently of the failed result append.
// https://developers.cloudflare.com/r2/platform/limits/
test("a scheduled sweep repairs a throttled outcome once", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const id = (await home(env, member)).me.id;
  const interrupted = afterBatch(env, () => {
    interrupted.VAULT = noWrites(env).VAULT;
  });
  await setOrgAdmin(interrupted, orgAdmin, { id, orgAdmin: true });
  const pending = await inspectLedger(env);
  assert.equal(pending.pending.length, 1);
  const run = () => worker.scheduled({ scheduledTime: Date.UTC(2027, 1, 3, 8, 15) }, env);
  await run();
  await run();
  const report = await inspectLedger(env);
  assert.equal(report.pending.length, 0);
  assert.deepEqual(
    report.committed.map((row) => row.operation),
    [pending.pending[0].operation],
  );
});

// #107 step 2. A missing immutable record must block further protected commits.
// https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#conditional-operations
test("a damaged ledger tip prevents the next protected commit", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const id = (await home(env, member)).me.id;
  await setOrgAdmin(env, orgAdmin, { id, orgAdmin: true });
  const valid = await inspectLedger(env);
  assert.ok(valid.tip);
  await env.VAULT.delete(`ledger/log/${valid.tip.hash}`);
  await assert.rejects(setOrgAdmin(env, orgAdmin, { id, orgAdmin: false }), /安全记录/);
  assert.equal((await audit(env)).filter((event) => event.action === "demote").length, 0);
});

// #107. A missing external watermark cannot turn a running installation into a fresh one.
test("a missing ledger head cannot produce an empty recovery checkpoint", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const other = await colleague(source, orgAdmin);
  const id = (await home(env, other)).me.id;
  await setOrgAdmin(env, orgAdmin, { id, orgAdmin: true });
  await env.VAULT.delete("ledger/head");
  await pause(env, { incident: "transfer" });
  await assert.rejects(checkpoint(env), /missing|continuity|watermark/i);
});

// #107 and https://developers.cloudflare.com/d1/worker-api/d1-database/#batch.
// Simulate transport loss after intent publication, before any D1 acknowledgement.
test("an unacknowledged mutation keeps its operation open for operator verification", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const peer = await colleague(source, orgAdmin);
  const id = (await home(env, peer)).me.id;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async () => {
          throw new DOMException("Transport timeout", "TimeoutError");
        };
      const prop = Reflect.get(db, key);
      return typeof prop === "function" ? prop.bind(db) : prop;
    },
  });
  await assert.rejects(setOrgAdmin({ ...env, DB }, orgAdmin, { id, orgAdmin: true }), /timeout/);
  const [unknown] = (await inspectLedger(env)).pending;
  assert.ok(unknown);
  await pause(env, { incident: "transfer" });
  await assert.rejects(checkpoint(env), new RegExp(unknown.operation));
  assert.deepEqual(
    (await inspectLedger(env)).pending.map((row) => row.operation),
    [unknown.operation],
  );
});

// https://developers.cloudflare.com/r2/reference/consistency/
// Lose a successful head response while another operator advances the same ledger.
test("a lost head response followed by a competing writer leaves no duplicate intent", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const a = (await home(env, await colleague(source, orgAdmin))).me.id;
  const b = (await home(env, await colleague(source, orgAdmin, "third@example.org"))).me.id;
  let lost = false;
  const VAULT = new Proxy(env.VAULT, {
    get(bucket, key) {
      if (key === "put")
        return async (...args: Parameters<R2Bucket["put"]>) => {
          const stored = await bucket.put(...args);
          if (stored && !lost && args[0] === "ledger/head") {
            lost = true;
            await setOrgAdmin(env, orgAdmin, { id: b, orgAdmin: true });
            throw new TypeError("Connection interrupted after storage commit");
          }
          return stored;
        };
      const prop = Reflect.get(bucket, key);
      return typeof prop === "function" ? prop.bind(bucket) : prop;
    },
  });
  await setOrgAdmin({ ...env, VAULT }, orgAdmin, { id: a, orgAdmin: true });
  const report = await inspectLedger(env);
  assert.deepEqual(report.pending, []);
  assert.deepEqual(
    report.committed.flatMap((row) => row.effects.map((e) => e.subject)).sort(),
    [a, b].sort(),
  );
});

// #107. A valid hash chain alone cannot settle contradictory outcomes.
test("a contradictory outcome cannot authorize a handoff", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const peer = await colleague(source, orgAdmin);
  await setOrgAdmin(env, orgAdmin, { id: (await home(env, peer)).me.id, orgAdmin: true });
  const { tip, committed } = await inspectLedger(env);
  assert.ok(tip);
  const position = tip.position + 1;
  const line = JSON.stringify({
    type: "rejected",
    operation: committed[0].operation,
    version: 1,
    position,
    previous: tip.hash,
  });
  const hash = createHash("sha256").update(line).digest("hex");
  await env.VAULT.put(`ledger/log/${hash}`, line);
  await env.VAULT.put("ledger/head", JSON.stringify({ hash, position }));
  await pause(env, { incident: "transfer" });
  await assert.rejects(checkpoint(env), /conflict|contradict/i);
});

// #101: conversion and the resulting Space Manager changes share a single revision.
test("Space conversion accounts for each new and departing Space Manager", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const leader = await bootstrap(env, messages);
  const peer = await colleague(setup, leader);
  const a = (await home(env, leader)).me.id;
  const b = (await home(env, peer)).me.id;
  const room = await createSpace(env, leader, { name: "未公开的规划" });
  await makePrivate(env, leader, { ...room, managers: [b], members: [a, b], excluded: [] });
  const events = (await audit(env)).filter((row) => row.space === room.id);
  const change = events.find((row) => row.action === "make-private");
  assert.ok(change);
  const handover = events.filter(
    (row) => row.revision === change.revision && ["step-down", "appoint"].includes(row.action),
  );
  assert.deepEqual(handover.map((r) => [r.action, r.actor, r.target]).sort(), [
    ["appoint", a, b],
    ["step-down", a, a],
  ]);
  assert.doesNotMatch(JSON.stringify(events), /未公开的规划/);
});

// #101: leaving and removal have different actors but both end stewardship.
test("leaving and removal record the associated end of Space authority", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(setup, lead);
  const who = (await home(env, peer)).me.id;
  const actor = (await home(env, lead)).me.id;
  const space = await createSpace(env, lead, { name: "内部方案", private: true });
  for (const voluntary of [false, true]) {
    await membership(env, lead, { ...space, member: who, add: true });
    await manager(env, lead, { ...space, member: who, appoint: true });
    if (voluntary) await leave(env, peer, space);
    else await membership(env, lead, { ...space, member: who, add: false });
  }
  const entries = (await audit(env)).filter((row) => row.space === space.id && row.target === who);
  for (const [action, consequence, by] of [
    ["leave", "step-down", who],
    ["remove", "dismiss", actor],
  ]) {
    const event = entries.find((row) => row.action === action);
    assert.ok(event);
    const end = entries.filter(
      (row) => row.revision === event.revision && row.action === consequence,
    );
    assert.deepEqual(
      end.map((row) => row.actor),
      [by],
    );
  }
});

// #101 and #107: automatic unpinning is a Space governance effect.
test("an automatic unpin shares the revision of the whole Post's removal", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const author = await colleague(setup, lead);
  for (const action of ["trash", "purge"]) {
    const { post } = await publish(env, author, opening("暂时置顶"));
    await pin(env, lead, { id: post, pinned: true });
    const target = { id: post, kind: "post" as const };
    if (action === "trash") await trash(env, lead, target);
    else await erase(env, lead, { ...target, fromTrash: false, confirm: true });
    const events = (await audit(env)).filter(
      (row) => row.space === "commons" && row.target === post,
    );
    const removal = events.find((row) => row.action === action);
    assert.ok(removal);
    assert.deepEqual(
      events.filter((row) => row.action === "unpin").map((row) => [row.actor, row.revision]),
      [[(await home(env, lead)).me.id, removal.revision]],
    );
  }
});
