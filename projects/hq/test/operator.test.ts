import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { invite } from "../src/invitations.ts";
import { createSpace } from "../src/spaces.ts";
import { runOperatorAction } from "../tools/operator.ts";
import { exchange, google, png, stored } from "./provider.ts";
import { bootstrap, codeFor, login, org, pair, site } from "./site.ts";

// #160 Acceptance Criterion #7: synchronous operator commands without an operations queue table.
test("synchronous operator actions cover status, pause, reopen, audit, backup, restore, and sanitize", async () => {
  const source = await site();
  const orgAdmin = await bootstrap(source.env, source.messages);

  // Confirm there is no asynchronous operations table in D1
  const opsTable = await source.env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'operations'",
  ).first();
  assert.equal(opsTable, null);

  const initial = await runOperatorAction(source.env, { action: "status" });
  assert.equal(initial.paused, false);
  assert.equal(initial.schemaVersion, 2);

  const link = await invite(source.env, orgAdmin, { note: "不要外传" });
  const events = await runOperatorAction(source.env, {
    action: "audit",
    after: Number(initial.auditSeq),
  });
  const records = events.records as { action: string }[];
  assert.deepEqual(
    records.map((row) => row.action),
    ["invite"],
  );
  assert.ok(!JSON.stringify(events).includes(link.id));
  assert.doesNotMatch(JSON.stringify(events), /不要外传|example.org/);

  const backupOut = await runOperatorAction(source.env, { action: "backup" });
  const receipt = backupOut.backup as { key: string; bytes: number };
  assert.match(receipt.key, /^backups\/\d{4}-\d{2}-\d{2}\.json\.gz$/);
  assert.ok(receipt.bytes > 0);

  // Restore into a fresh paused closed target synchronously
  const target = await site();
  target.env.VAULT = source.env.VAULT;
  const closedTarget = { ...target.env, MAINTENANCE: "closed" };
  await runOperatorAction(closedTarget, { action: "pause", subject: "restore" });
  const pausedStatus = await runOperatorAction(closedTarget, { action: "status" });
  assert.equal(pausedStatus.paused, true);
  assert.equal(pausedStatus.incident, "restore");

  const restored = await runOperatorAction(closedTarget, { action: "restore", key: receipt.key });
  assert.equal(restored.clearedEphemeral, true);
  const sanitized = await runOperatorAction(closedTarget, { action: "sanitize" });
  assert.equal(sanitized.clearedEphemeral, true);
  await runOperatorAction(closedTarget, { action: "reopen" });
  assert.equal((await runOperatorAction(target.env, { action: "status" })).paused, false);
  await login(target, source.env.OWNER);
});

test("pause closes both application and media origins immediately until reopened", async (t) => {
  const { env, admin: orgAdmin, member } = await pair();
  const id = (await home(env, member)).me.id;
  google(t);
  const { handle } = await stored(env, orgAdmin, "最新排期.png", png);
  const { origin, cookie } = await exchange(env, member);
  const readMedia = () =>
    worker.fetch(new Request(`${origin}/m/${handle}`, { headers: { cookie } }), env);
  assert.equal((await readMedia()).status, 200);

  await runOperatorAction(env, { action: "pause", subject: id });
  const appRes = await worker.fetch(
    new Request(`${env.ORIGIN}/`, { headers: { cookie: `__Host-hq=${member}` } }),
    env,
  );
  assert.equal(appRes.status, 503);
  assert.doesNotMatch(await appRes.text(), /李澄|样例|排期/);
  const mediaRes = await readMedia();
  assert.equal(mediaRes.status, 503);
  assert.equal(mediaRes.headers.get("Cache-Control"), "private, no-store");

  await runOperatorAction(env, { action: "reopen" });
  assert.equal((await readMedia()).status, 200);
});

test("synchronous sole Org Admin recovery verifies email, resets private Spaces, and keeps secrets out of receipts", async () => {
  const setup = await org();
  const { env, messages, admin: orgAdmin } = setup;
  const member = (await home(env, orgAdmin)).me.id;
  const priv = await createSpace(env, orgAdmin, { name: "试印", private: true });

  await runOperatorAction(env, { action: "pause", subject: member });
  await assert.rejects(home(env, orgAdmin), /暂停/);

  const email = "recovered@example.org";
  const account = { operator: crypto.randomUUID(), member, email, verified: true };
  await assert.rejects(runOperatorAction(env, { ...account, verified: false, action: "start" }));
  const startReceipt = await runOperatorAction(env, { ...account, action: "start" });
  const code = codeFor(messages, email);
  await assert.rejects(
    runOperatorAction(env, {
      ...account,
      code: code === "000000" ? "111111" : "000000",
      action: "complete",
    }),
  );
  const completeReceipt = await runOperatorAction(env, { ...account, code, action: "complete" });
  for (const secret of [email, code]) {
    assert.ok(!JSON.stringify([startReceipt, completeReceipt]).includes(secret));
  }
  await runOperatorAction(env, { action: "reopen" });
  await assert.rejects(home(env, orgAdmin));
  const profile = await home(env, await login(setup, email));
  assert.equal(profile.me.id, member);
  assert.equal(profile.me.orgAdmin, true);
  assert.ok(!profile.spaces.some((s) => s.id === priv.id));

  const trace = (
    (await runOperatorAction(env, { action: "audit", after: 0 })).records as {
      action: string;
      actor: string;
      target: string;
    }[]
  ).filter((a) => a.action === "operator-recovery");
  assert.deepEqual(
    trace.map((a) => [a.actor, a.target]),
    [[account.operator, member]],
  );
  assert.doesNotMatch(JSON.stringify(trace), /recovered|试印|example.org/);
});
