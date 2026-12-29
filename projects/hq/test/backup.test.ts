import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { invite } from "../src/invitations.ts";
import { inspectLedger } from "../src/ledger.ts";
import { setOrgAdmin } from "../src/members.ts";
import { snapshot, snapshots } from "../src/operations/backup.ts";
import { publish } from "../src/posts.ts";
import { archive, createSpace, dispose } from "../src/spaces.ts";
import { erase } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { google, png, stored } from "./provider.ts";
import { bootstrap, colleague, site } from "./site.ts";

// #107. The daily backup is an operator-readable artifact. Verify it without using the writer.
test("daily snapshots have independent content, identity, binary and audit evidence", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const orgAdmin = await bootstrap(env, messages);
  const room = await createSpace(env, orgAdmin, { name: "底片" });
  const invitation = await invite(env, orgAdmin);
  await publish(env, orgAdmin, opening("北门集合", room.id));
  google(t);
  await stored(env, orgAdmin, "样张.png", png);
  await worker.scheduled({ scheduledTime: Date.now() }, env);
  const entries = await snapshots(env);
  assert.equal(entries.length, 1);
  const [entry] = entries;
  const manifest = await (await env.VAULT.get(entry.key))?.text();
  assert.ok(manifest);
  assert.equal(createHash("sha256").update(manifest).digest("hex"), entry.hash);
  const info = JSON.parse(manifest);
  assert.match(info.cutoff, /^[1-9][0-9]*$/);
  assert.deepEqual(info.unresolved, []);
  const sections = new Map<string, string>();
  for (const part of info.parts) {
    const raw = await (await env.VAULT.get(part.key))?.text();
    assert.ok(raw);
    assert.equal(createHash("sha256").update(raw).digest("hex"), part.hash);
    assert.equal(JSON.parse(raw).length, part.count);
    sections.set(part.group, (sections.get(part.group) ?? "") + raw);
  }
  assert.match(sections.get("content") ?? "", /北门集合/);
  assert.doesNotMatch(sections.get("content") ?? "", /example.org/);
  assert.match(sections.get("identity") ?? "", /first@example.org/);
  assert.match(sections.get("audit") ?? "", /promote/);
  assert.match(sections.get("audit") ?? "", /appoint/);
  assert.match(sections.get("binary") ?? "", /"bytes":"68"/);
  assert.ok(sections.get("binary")?.includes(createHash("sha256").update(png).digest("hex")));
  const serialized = [manifest, ...sections.values()].join("\n");
  for (const secret of [orgAdmin, invitation.id, "upload_id", "local-access", "grant-for-test"])
    assert.ok(!serialized.includes(secret));
});

// #107. At most one daily artifact per UTC day, keeping the seven most recent.
test("daily rotation keeps seven complete manifests without rotating the independent ledger", async (t) => {
  const setup = await site();
  const { env, messages } = setup;
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 1, 1) });
  const orgAdmin = await bootstrap(env, messages);
  const peer = await colleague(setup, orgAdmin);
  await setOrgAdmin(env, orgAdmin, { id: (await home(env, peer)).me.id, orgAdmin: true });
  const tick = () => worker.scheduled({ scheduledTime: Date.now() }, env);
  await tick();
  const [oldest] = await snapshots(env);
  await tick();
  assert.equal((await snapshots(env)).length, 1);
  for (let i = 1; i < 8; i++) {
    t.mock.timers.tick(86400000);
    await tick();
  }
  const list = await snapshots(env);
  assert.equal(list.length, 7);
  assert.equal(list.at(-1)?.at, Date.UTC(2027, 1, 2));
  assert.equal(await env.VAULT.get(oldest.key), null);
  assert.equal((await inspectLedger(env)).committed.length, 1);
});

// #107. Suspend the external transfer while a Member erases an Entry.
// No wall-clock delay, assumed queue order or matching on SQL.
test("erasure retires existing exports and cancels a concurrent snapshot", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 3, 1) });
  const orgAdmin = await bootstrap(env, messages);
  const head = await publish(env, orgAdmin, opening("敏感信息"));
  const tick = (target = env) => worker.scheduled({ scheduledTime: Date.now() }, target);
  await tick();
  const [old] = await snapshots(env);
  t.mock.timers.tick(86400000);
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const VAULT = new Proxy(env.VAULT, {
    get(bucket, key) {
      if (key === "put")
        return async (...args: Parameters<R2Bucket["put"]>) => {
          const outcome = await bucket.put(...args);
          reached.resolve();
          await resume.promise;
          return outcome;
        };
      const prop = Reflect.get(bucket, key);
      return typeof prop === "function" ? prop.bind(bucket) : prop;
    },
  });
  const during = tick({ ...env, VAULT });
  await reached.promise;
  await erase(env, orgAdmin, { id: head.post, kind: "post", fromTrash: false, confirm: true });
  resume.resolve();
  await during;
  assert.deepEqual(await snapshots(env), []);
  t.mock.timers.tick(900000);
  await tick();
  assert.equal(await env.VAULT.get(old.key), null);
  const available = await snapshots(env);
  assert.equal(available.length, 1);
  const manifest = await (await env.VAULT.get(available[0].key))?.json<{
    parts: { key: string }[];
  }>();
  assert.ok(manifest);
  for (const part of manifest.parts)
    assert.doesNotMatch((await (await env.VAULT.get(part.key))?.text()) ?? "", /敏感信息/);
});

// #107 and ADR 0015. A manual refresh must not displace another day's backup.
test("an operator refresh preserves seven different daily restore points", async (t) => {
  const { env, messages } = await site();
  const day = 86400000;
  const start = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await bootstrap(env, messages);
  for (let i = 0; i < 7; i++) {
    t.mock.timers.setTime(start + i * day);
    await snapshot(env);
  }
  t.mock.timers.tick(60000);
  const extra = await snapshot(env);
  assert.ok(extra);
  const catalog = await snapshots(env);
  assert.deepEqual(
    catalog.map((row) => new Date(row.at).getUTCDate()),
    [7, 6, 5, 4, 3, 2, 1],
  );
  assert.equal(catalog[0].id, extra.id);
});

// #107, ADR 0013. Only a non-resurrectable handle may remain in the binary manifest.
test("disposal keeps a redaction barrier without the private Space or file name", async (t) => {
  const { env, messages } = await site();
  const lead = await bootstrap(env, messages);
  google(t);
  const space = await createSpace(env, lead, { name: "摄影工作组", private: true });
  const item = await stored(env, lead, "布展图.png", png, space.id);
  await archive(env, lead, { id: space.id, archive: true });
  await dispose(env, lead, { id: space.id, blind: false, confirm: true });
  const receipt = await snapshot(env);
  assert.ok(receipt);
  const manifest = await (await env.VAULT.get(receipt.key))?.json<{
    parts: { key: string; group: string }[];
  }>();
  assert.ok(manifest);
  const binary = [];
  for (const part of manifest.parts.filter((p) => p.group === "binary")) {
    const content = await (await env.VAULT.get(part.key))?.text();
    assert.ok(content);
    assert.doesNotMatch(content, /布展图|摄影工作组/);
    binary.push(...JSON.parse(content));
  }
  const barrier = binary.find((row) => row.id === item.handle);
  assert.equal(barrier?.data?.state, "REDACTED");
  assert.equal(JSON.stringify(barrier).includes(space.id), false);
});
