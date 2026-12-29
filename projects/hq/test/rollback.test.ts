import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import { invitations, invite } from "../src/invitations.ts";
import { snapshot } from "../src/operations/backup.ts";
import { pause, reopen } from "../src/operations/control.ts";
import { checkpoint, restoreBookmark, restoreSnapshot } from "../src/operations/recovery.ts";
import { createSpace, makePrivate, membership, overview } from "../src/spaces.ts";
import { bootstrap, colleague, login, site } from "./site.ts";

// #107. An incorrect D1 binding may have a matching revision counter and an empty ledger.
test("a checkpoint from a different installation cannot open this backup", async () => {
  const a = await site();
  await bootstrap(a.env, a.messages);
  const copy = await snapshot(a.env);
  assert.ok(copy);
  const b = await site();
  await bootstrap(b.env, b.messages);
  b.env.VAULT = a.env.VAULT;
  await pause(b.env, { incident: "transfer" });
  const proof = await checkpoint(b.env);
  const dest = await site();
  dest.env.VAULT = a.env.VAULT;
  await pause(dest.env, { incident: "restore" });
  await assert.rejects(restoreSnapshot(dest.env, copy, proof), /installation/);
  await assert.rejects(reopen(dest.env));
});

// https://developers.cloudflare.com/d1/reference/time-travel/
// Preserve a real old D1 while the recovered primary continues writing to the same ledger.
test("Time Travel recovery invalidates old grants and replays later removals", async () => {
  const old = await site();
  const { env, messages } = old;
  const orgAdmin = await bootstrap(env, messages);
  const guest = await colleague(old, orgAdmin);
  const member = (await home(env, guest)).me.id;
  const room = await createSpace(env, orgAdmin, { name: "创作记录", private: true });
  await membership(env, orgAdmin, { ...room, member, add: true });
  await invite(env, orgAdmin);
  const before = await snapshot(env);
  assert.ok(before);
  await pause(env, { incident: "transfer" });
  const earlier = await checkpoint(env);
  const current = await site();
  current.env.VAULT = env.VAULT;
  await pause(current.env, { incident: "restore" });
  await restoreSnapshot(current.env, before, earlier);
  await reopen(current.env);
  const lead = await login(current, env.OWNER);
  await membership(current.env, lead, { ...room, member, add: false });
  await pause(current.env, { incident: "transfer" });
  const latest = await checkpoint(current.env);
  await assert.rejects(restoreBookmark(env, latest), /maintenance/i);
  await restoreBookmark({ ...env, MAINTENANCE: "closed" }, latest);
  await reopen(env);
  await assert.rejects(home(env, orgAdmin), /重新登录/);
  await assert.rejects(home(env, guest), /重新登录/);
  assert.deepEqual(await invitations(env, await login(old, env.OWNER)), []);
  await assert.rejects(overview(env, await login(old, "li@example.org"), room));
});

// #107. The old snapshot lacks one person in a confirmed private roster.
// Retrying via a different recovery mode must not skip outstanding restrictions.
test("a failed recovery target cannot be recycled as a new Time Travel source", async () => {
  const src = await site();
  const { env, messages } = src;
  const orgAdmin = await bootstrap(env, messages);
  const room = await createSpace(env, orgAdmin, { name: "方案" });
  const before = await snapshot(env);
  assert.ok(before);
  const later = await colleague(src, orgAdmin);
  const peer = (await home(env, later)).me.id;
  const lead = (await home(env, orgAdmin)).me.id;
  await makePrivate(env, orgAdmin, {
    ...room,
    members: [peer, lead],
    managers: [lead],
    excluded: [],
  });
  await pause(env, { incident: "transfer" });
  const proof = await checkpoint(env);
  const dest = await site();
  dest.env.VAULT = env.VAULT;
  await pause(dest.env, { incident: "restore" });
  await assert.rejects(restoreSnapshot(dest.env, before, proof), /private roster/);
  await assert.rejects(
    restoreBookmark({ ...dest.env, MAINTENANCE: "closed" }, proof),
    /fresh|earlier incident/i,
  );
  await assert.rejects(reopen(dest.env));
});

// #107. Neither a valid digest nor an old D1 can establish a missing operation's outcome.
test("a manifest with an unaccounted operation cannot pass the recovery fence", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  await createSpace(env, orgAdmin, { name: "讨论" });
  const source = await snapshot(env);
  assert.ok(source);
  const record = await (await env.VAULT.get(source.key))?.json<object>();
  const unknown = crypto.randomUUID();
  const text = JSON.stringify({ ...record, unresolved: [unknown] });
  const key = "partial/manifest.json";
  await env.VAULT.put(key, text);
  await pause(env, { incident: "transfer" });
  const proof = await checkpoint(env);
  const dest = await site();
  dest.env.VAULT = env.VAULT;
  await pause(dest.env, { incident: "restore" });
  const hash = createHash("sha256").update(text).digest("hex");
  await assert.rejects(
    restoreSnapshot(dest.env, { ...source, key, hash }, proof),
    /unresolved|unknown|unaccounted/i,
  );
  await assert.rejects(reopen(dest.env));
});
