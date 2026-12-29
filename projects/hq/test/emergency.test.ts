import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { completeOperatorRecovery, startOperatorRecovery } from "../src/operations/account.ts";
import { audit } from "../src/operations/audit.ts";
import { pause, reopen, revokeIncident } from "../src/operations/control.ts";
import { createSpace } from "../src/spaces.ts";
import { exchange, google, png, stored } from "./provider.ts";
import { bootstrap, codeFor, colleague, login, noWrites, site } from "./site.ts";

// #107 emergency response and ADR 0015. Suspension is independent of the ledger.
test("an emergency closes both hosts during a ledger outage and requires revocation evidence", async (t) => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const id = (await home(env, member)).me.id;
  google(t);
  const { handle } = await stored(env, orgAdmin, "最新排期.png", png);
  const { origin, cookie } = await exchange(env, member);
  const read = () =>
    worker.fetch(new Request(`${origin}/m/${handle}`, { headers: { cookie } }), env);
  assert.equal((await read()).status, 200);
  await pause(noWrites(env), { incident: id });
  const application = await worker.fetch(
    new Request(`${env.ORIGIN}/`, { headers: { cookie: `__Host-hq=${member}` } }),
    env,
  );
  assert.equal(application.status, 503);
  assert.doesNotMatch(await application.text(), /李澄|样例|排期/);
  const file = await read();
  assert.equal(file.status, 503);
  assert.equal(file.headers.get("Cache-Control"), "private, no-store");
  await assert.rejects(reopen(env), /revocation/);
  assert.equal((await read()).status, 503);
});

// #107. Operator receives the Org Admin's request over an existing trusted route.
// A failed ledger write keeps both hosts closed. A committed deactivation permits reopening.
test("emergency recovery needs an active Org Admin and a verified durable revocation", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(setup, lead);
  const orgAdmin = (await home(env, lead)).me.id;
  const incident = (await home(env, peer)).me.id;
  await pause(env, { incident });
  await assert.rejects(revokeIncident(env, { orgAdmin: incident, verified: true }));
  await assert.rejects(revokeIncident(env, { orgAdmin, verified: false }));
  await assert.rejects(revokeIncident(noWrites(env), { orgAdmin, verified: true }));
  await assert.rejects(reopen(env));
  const proof = await revokeIncident(env, { orgAdmin, verified: true });
  assert.equal(proof.subject, incident);
  assert.ok(proof.revision > 0);
  assert.equal(
    (await audit(env)).filter((a) => a.target === incident && a.action === "deactivate").length,
    1,
  );
  await reopen(env);
  const authorized = await worker.fetch(
    new Request(env.ORIGIN, { headers: { cookie: `__Host-hq=${lead}` } }),
    env,
  );
  assert.equal(authorized.status, 200);
  await assert.rejects(home(env, peer), /重新登录/);
});

// #101. The only Org Admin is recovered in place, with the same private-access reset.
test("sole Org Admin recovery requires independent proof and a fresh mailbox", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const incident = (await home(env, orgAdmin)).me.id;
  const space = await createSpace(env, orgAdmin, { name: "试印", private: true });
  await pause(env, { incident });
  const email = "recovered@example.org";
  const input = { member: incident, email, operator: crypto.randomUUID(), verified: true };
  await assert.rejects(startOperatorRecovery(env, { ...input, verified: false }));
  await startOperatorRecovery(env, input);
  const code = codeFor(messages, email);
  await assert.rejects(
    completeOperatorRecovery(env, { ...input, code: code === "000000" ? "111111" : "000000" }),
  );
  await assert.rejects(reopen(env));
  await completeOperatorRecovery(env, { ...input, code });
  await reopen(env);
  await assert.rejects(home(env, orgAdmin));
  const profile = await home(env, await login(setup, email));
  assert.equal(profile.me.id, incident);
  assert.ok(profile.me.orgAdmin);
  assert.ok(!profile.spaces.some((s) => s.id === space.id));
  const trace = (await audit(env)).filter((a) => a.action === "operator-recovery");
  assert.deepEqual(
    trace.map((a) => [a.actor, a.target]),
    [[input.operator, incident]],
  );
  assert.doesNotMatch(JSON.stringify(trace), /recovered|试印|example.org/);
});
