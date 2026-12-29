import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type TestContext, test } from "node:test";
import { activity } from "../src/activity.ts";
import { home, requestCode, verifyCode } from "../src/admission.ts";
import { copy, copyPlan } from "../src/copy.ts";
import { drive, folder, organize } from "../src/drive.ts";
import { changeEmail, startChange } from "../src/email.ts";
import worker from "../src/index.ts";
import { invitations, invite } from "../src/invitations.ts";
import { inspectLedger } from "../src/ledger.ts";
import { deactivate, reactivate, setOrgAdmin } from "../src/members.ts";
import { completeOperatorRecovery, startOperatorRecovery } from "../src/operations/account.ts";
import { audit } from "../src/operations/audit.ts";
import { snapshot, snapshots } from "../src/operations/backup.ts";
import { pause, reopen } from "../src/operations/control.ts";
import { checkpoint, restoreSnapshot } from "../src/operations/recovery.ts";
import { lock, publish } from "../src/posts.ts";
import {
  archive,
  createSpace,
  dispose,
  follow,
  makePrivate,
  membership,
  overview,
} from "../src/spaces.ts";
import { bin, erase, eraseItem, restore, trash, trashItem } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { google, png, stored } from "./provider.ts";
import { bootstrap, codeFor, colleague, login, noWrites, type Site, site } from "./site.ts";

async function isolated(source: Site) {
  const target = await site();
  target.env.VAULT = source.env.VAULT;
  await pause(source.env, { incident: "transfer" });
  const boundary = await checkpoint(source.env);
  await pause(target.env, { incident: "restore" });
  return { ...target, boundary };
}

// #107. Restore the first administration seal while invalidating all old credentials.
test("isolated restore retains first admission and invalidates old codes, sessions and invitations", async () => {
  const origin = await site();
  const { env, messages } = origin;
  const orgAdmin = await bootstrap(env, messages);
  const member = (await home(env, orgAdmin)).me.id;
  const link = await invite(env, orgAdmin);
  await requestCode(env, { email: "invited@example.org", invitation: link.id });
  const code = codeFor(messages, "invited@example.org");
  const copy = await snapshot(env);
  assert.ok(copy);
  const target = await isolated(origin);
  await restoreSnapshot(target.env, copy, target.boundary);
  await reopen(target.env);
  await assert.rejects(home(target.env, orgAdmin), /重新登录/);
  await assert.rejects(
    verifyCode(target.env, { email: "invited@example.org", invitation: link.id, code }),
  );
  const session = await login(target, target.env.OWNER);
  const profile = await home(target.env, session);
  assert.equal(profile.me.id, member);
  assert.equal(profile.me.orgAdmin, true);
  assert.deepEqual(
    profile.spaces.map((space) => space.name),
    ["广场"],
  );
  assert.deepEqual(await invitations(target.env, session), []);
  assert.deepEqual(
    (await audit(target.env)).map((row) => row.action),
    ["admit", "promote", "invite"],
  );
});

// #107 private removal, case 5. Restore a snapshot taken before a confirmed removal.
test("restoring an older snapshot cannot reinstate a removed private Member", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const guest = await colleague(source, orgAdmin);
  const member = (await home(env, guest)).me.id;
  const space = await createSpace(env, orgAdmin, { name: "内部创作", private: true });
  await membership(env, orgAdmin, { ...space, member, add: true });
  const before = await snapshot(env);
  assert.ok(before);
  await membership(env, orgAdmin, { ...space, member, add: false });
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  await reopen(target.env);
  const signed = await login(target, "li@example.org");
  const restored = await home(target.env, signed);
  assert.equal(restored.me.id, member);
  assert.deepEqual(
    restored.spaces.map((s) => s.name),
    ["广场"],
  );
  assert.doesNotMatch(JSON.stringify(await activity(target.env, signed)), new RegExp(space.id));
});

// #107. Replay the exact converted roster and role outcomes. Never infer wider membership.
test("replay applies conversion, role changes and deactivation resets to an earlier open Space", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(source, orgAdmin);
  const reader = await colleague(source, orgAdmin, "other@example.org");
  const a = (await home(env, orgAdmin)).me.id;
  const b = (await home(env, writer)).me.id;
  const c = (await home(env, reader)).me.id;
  const room = await createSpace(env, writer, { name: "未定方案" });
  const open = await createSpace(env, orgAdmin, { name: "场务" });
  await follow(env, reader, { ...open, following: true });
  await setOrgAdmin(env, orgAdmin, { id: c, orgAdmin: true });
  const before = await snapshot(env);
  assert.ok(before);
  await makePrivate(env, writer, { ...room, members: [b, c], managers: [b], excluded: [] });
  await setOrgAdmin(env, orgAdmin, { id: b, orgAdmin: true });
  await deactivate(env, orgAdmin, { id: c });
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  await reopen(target.env);
  const lead = await login(target, env.OWNER);
  const creator = await login(target, "li@example.org");
  assert.equal((await home(target.env, lead)).me.id, a);
  await assert.rejects(overview(target.env, lead, room));
  assert.equal((await home(target.env, creator)).me.orgAdmin, true);
  const data = await overview(target.env, creator, room);
  assert.equal(data.private, true);
  assert.deepEqual(data.managers, [b]);
  assert.deepEqual(data.members, [b]);
  await reactivate(target.env, lead, { id: c });
  const reset = await login(target, "other@example.org");
  assert.equal((await home(target.env, reset)).me.orgAdmin, false);
  assert.equal((await overview(target.env, reset, open)).following, false);
  await assert.rejects(overview(target.env, reset, room));
});

// #107. The two moves cross the backup's subtree boundary in opposite directions.
test("Folder replay honors the exact purge set and spares a moved File and an independent copy", async (t) => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  google(t);
  const space = "commons";
  const folderA = await folder(env, orgAdmin, { space, name: "候选" });
  const first = await stored(env, orgAdmin, "保留.png", png);
  const last = await stored(env, orgAdmin, "销毁.png", png);
  const outside = await drive(env, orgAdmin, { space });
  const keep = outside.items.find((item) => item.id === first.file);
  const destroy = outside.items.find((item) => item.id === last.file);
  assert.ok(keep && destroy);
  const nested = await organize(env, orgAdmin, { ...keep, parent: folderA.id });
  const dest = { space, handle: last.handle };
  const choice = await copyPlan(env, orgAdmin, dest);
  const saved = await copy(env, orgAdmin, {
    ...dest,
    name: "副本.png",
    audience: choice.audience,
    confirmed: false,
    operation: crypto.randomUUID(),
  });
  const before = await snapshot(env);
  assert.ok(before);
  await organize(env, orgAdmin, { ...nested, parent: undefined });
  await organize(env, orgAdmin, { ...destroy, parent: folderA.id });
  await eraseItem(env, orgAdmin, { ...folderA, confirm: true, fromTrash: false });
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  await reopen(target.env);
  const session = await login(target, env.OWNER);
  const root = await drive(target.env, session, { space });
  assert.deepEqual(root.items.map((item) => item.id).sort(), [saved.id, first.file].sort());
  assert.equal((await overview(target.env, session, { id: space })).bytes, 2 * png.length);
});

// #107. Purge an entire Post after a lock notice had already been snapshotted.
test("replaying a purge removes the old Post and its free-text reasons", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(source, orgAdmin);
  const { post } = await publish(env, writer, opening("旧版"));
  await lock(env, orgAdmin, { id: post, locked: true, reason: "需要核对署名" });
  const before = await snapshot(env);
  assert.ok(before);
  await erase(env, orgAdmin, { kind: "post", id: post, confirm: true, fromTrash: false });
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  await reopen(target.env);
  const fresh = await login(target, "li@example.org");
  const notices = (await activity(target.env, fresh)).notices;
  assert.equal(notices.length, 1);
  assert.equal(notices[0].reason, undefined);
  await assert.rejects(
    lock(target.env, await login(target, env.OWNER), { id: post, locked: false }),
    /此内容不可用/,
  );
});

// #101 retains Organization audit but never restores a disposed Space's own records.
test("disposal replay removes private notices and Space audit without erasing Organization events", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(source, orgAdmin);
  const member = (await home(env, writer)).me.id;
  const room = await createSpace(env, orgAdmin, { name: "备选素材", private: true });
  await membership(env, orgAdmin, { ...room, member, add: true });
  const before = await snapshot(env);
  assert.ok(before);
  await archive(env, orgAdmin, { ...room, archive: true });
  await dispose(env, orgAdmin, { ...room, blind: false, confirm: true });
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  await reopen(target.env);
  const fresh = await login(target, "li@example.org");
  await assert.rejects(overview(target.env, fresh, room));
  assert.deepEqual((await activity(target.env, fresh)).notices, []);
  const events = await audit(target.env);
  assert.equal(events.filter((row) => row.space === room.id).length, 0);
  assert.ok(events.some((row) => row.target === member && row.action === "admit"));
});

// #107. The ledger excludes email addresses. Never guess the new binding.
test("a sole Org Admin rebind keeps restore fenced until a new identity proof", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const member = (await home(env, orgAdmin)).me.id;
  const before = await snapshot(env);
  assert.ok(before);
  const email = "new@example.org";
  await startChange(env, orgAdmin, { email });
  await changeEmail(env, orgAdmin, {
    oldCode: codeFor(messages, env.OWNER),
    newCode: codeFor(messages, email),
  });
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  await assert.rejects(reopen(target.env), /recovery/);
  const input = { operator: crypto.randomUUID(), member, email, verified: true };
  await startOperatorRecovery(target.env, input);
  await completeOperatorRecovery(target.env, { ...input, code: codeFor(target.messages, email) });
  await reopen(target.env);
  await requestCode(target.env, { email: env.OWNER });
  assert.equal(
    target.messages.some((m) => m.to === env.OWNER),
    false,
  );
  const signed = await login(target, email);
  assert.equal((await home(target.env, signed)).me.id, member);
});

// #107. Restoration cannot infer a missing Trash event from a clean ledger.
test("an expired blind interval needs newer evidence before restoring", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 1, 1) });
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const { post } = await publish(env, orgAdmin, opening("回收站示例"));
  const before = await snapshot(env);
  assert.ok(before);
  await trash(env, orgAdmin, { kind: "post", id: post });
  t.mock.timers.tick(31 * 86400000);
  await worker.scheduled({ scheduledTime: Date.now() }, noWrites(env));
  const target = await isolated(source);
  await assert.rejects(restoreSnapshot(target.env, before, target.boundary), /expiry.*newer/i);
  await assert.rejects(reopen(target.env));
});

// #107. This backup includes the original Trash timestamp and is itself under 30 days old.
test("offline recovery commits original Trash expiry to the ledger before reopening", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 1, 1) });
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const { post } = await publish(env, orgAdmin, opening("30 天清理"));
  await trash(env, orgAdmin, { kind: "post", id: post });
  t.mock.timers.tick(5 * 86400000);
  const before = await snapshot(env);
  assert.ok(before);
  t.mock.timers.tick(25 * 86400000);
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  const report = await inspectLedger(target.env);
  assert.deepEqual(report.pending, []);
  assert.deepEqual(
    report.committed.flatMap((line) => line.effects.map((e) => [e.kind, e.subject])),
    [["erase", post]],
  );
  await reopen(target.env);
  const fresh = await login(target, env.OWNER);
  assert.deepEqual(await bin(target.env, fresh, { space: "commons" }), []);
});

// #107. An incomplete export can have a valid byte digest and still omit an entire section.
test("a self-consistent digest cannot make an incomplete snapshot restorable", async () => {
  const source = await site();
  const { env, messages } = source;
  await bootstrap(env, messages);
  const before = await snapshot(env);
  assert.ok(before);
  const info = await (await env.VAULT.get(before.key))?.json<{ parts: { group: string }[] }>();
  assert.ok(info);
  assert.ok(info.parts.some((p) => p.group === "audit"));
  const text = JSON.stringify({ ...info, parts: info.parts.filter((p) => p.group !== "audit") });
  const key = "incomplete/manifest.json";
  await env.VAULT.put(key, text);
  const hash = createHash("sha256").update(text).digest("hex");
  const target = await isolated(source);
  await assert.rejects(
    restoreSnapshot(target.env, { ...before, key, hash }, target.boundary),
    /incomplete|count/i,
  );
  await assert.rejects(reopen(target.env));
});

// #107: the missing post-snapshot Trash event can expire while both hosts stay closed.
test("reopening rechecks the expiry window after a lengthy restore hold", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 1, 1) });
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const post = await publish(env, orgAdmin, opening("停用前的记录"));
  const before = await snapshot(env);
  assert.ok(before);
  await trash(env, orgAdmin, { kind: "post", id: post.post });
  const target = await isolated(source);
  t.mock.timers.tick(29 * 86400000);
  await restoreSnapshot(target.env, before, target.boundary);
  t.mock.timers.tick(86400000);
  await assert.rejects(reopen(target.env), /expiry.*newer/i);
  await assert.rejects(home(target.env, orgAdmin), /暂停/);
});

// #107: a moved subtree survives even when its old parent owned the Trash event at cutoff.
test("replay releases inherited Trash on all descendants moved out before purge", async (t) => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  google(t);
  const space = "commons";
  const outer = await folder(env, orgAdmin, { space, name: "归档" });
  const inner = await folder(env, orgAdmin, { space, name: "保留", parent: outer.id });
  const image = await stored(env, orgAdmin, "图.png", png);
  await organize(env, orgAdmin, { id: image.file, name: "图.png", version: 1, parent: inner.id });
  const receipt = await trashItem(env, orgAdmin, outer);
  const before = await snapshot(env);
  assert.ok(before);
  await restore(env, orgAdmin, { ...receipt, id: outer.id });
  const [nested] = (await drive(env, orgAdmin, { space, parent: outer.id })).items;
  await organize(env, orgAdmin, { ...nested, parent: undefined });
  const original = (await drive(env, orgAdmin, { space })).items.find(
    (item) => item.id === outer.id,
  );
  assert.ok(original);
  await eraseItem(env, orgAdmin, { ...original, confirm: true, fromTrash: false });
  const target = await isolated(source);
  await restoreSnapshot(target.env, before, target.boundary);
  await reopen(target.env);
  const reader = await login(target, env.OWNER);
  const kept = await drive(target.env, reader, { space, parent: inner.id });
  assert.deepEqual(
    kept.items.map((row) => row.name),
    ["图.png"],
  );
});

// #107: replacing D1 does not transfer ownership of old backup objects to a different operator.
// https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#r2bucket
test("online exports from a replaced database retire after the first clean recovery point", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const source = await site();
  const { env, messages } = source;
  const first = await bootstrap(env, messages);
  const { post } = await publish(env, first, opening("需彻底删除的资料"));
  const original = await snapshot(env);
  assert.ok(original);
  const saved = await (await env.VAULT.get(original.key))?.json<{ parts: { key: string }[] }>();
  assert.ok(saved);
  const target = await isolated(source);
  await restoreSnapshot(target.env, original, target.boundary);
  await reopen(target.env);
  const restored = await login(target, env.OWNER);
  await erase(target.env, restored, { kind: "post", id: post, confirm: true, fromTrash: false });
  t.mock.timers.tick(900000);
  await worker.scheduled({ scheduledTime: Date.now() }, target.env);
  assert.equal((await snapshots(target.env)).length, 1);
  for (const key of [original.key, ...saved.parts.map((p) => p.key)]) {
    assert.equal(await target.env.VAULT.head(key), null);
  }
  assert.equal((await inspectLedger(target.env)).committed.at(-1)?.effects[0].subject, post);
});

// https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#r2bucket
async function sweepAfterFailedExport(t: TestContext, target: Site) {
  t.mock.timers.tick(14 * 60_000);
  await assert.rejects(snapshot(noWrites(target.env)));
  t.mock.timers.tick(60_000);
  await worker.scheduled({ scheduledTime: Date.now() }, target.env);
}

// #107. A failed export is never a replacement for the recovery point in R2.
test("a sweep keeps the previous recovery point until a replacement succeeds", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const source = await site();
  await bootstrap(source.env, source.messages);
  const original = await snapshot(source.env);
  assert.ok(original);
  const target = await isolated(source);
  await restoreSnapshot(target.env, original, target.boundary);
  await reopen(target.env);
  await sweepAfterFailedExport(t, target);
  assert.deepEqual(await snapshots(target.env), []);
  assert.ok(await target.env.VAULT.head(original.key));
  t.mock.timers.tick(15 * 60_000);
  await worker.scheduled({ scheduledTime: Date.now() }, target.env);
  assert.equal((await snapshots(target.env)).length, 1);
  assert.equal(await target.env.VAULT.head(original.key), null);
});

// #107. Retirement of erased data takes precedence over availability of an older copy.
test("a sweep drops superseded backups with erased data even when a new export failed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const source = await site();
  const member = await bootstrap(source.env, source.messages);
  const { post } = await publish(source.env, member, opening("临时内容"));
  const original = await snapshot(source.env);
  assert.ok(original);
  const target = await isolated(source);
  await restoreSnapshot(target.env, original, target.boundary);
  await reopen(target.env);
  const admin = await login(target, target.env.OWNER);
  await erase(target.env, admin, { kind: "post", id: post, confirm: true, fromTrash: false });
  await sweepAfterFailedExport(t, target);
  assert.equal(await target.env.VAULT.head(original.key), null);
});

// #107. Committed erasures still invalidate exports when replay precedes the first sweep.
test("a sweep removes an export invalidated by an erasure before database replacement", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const source = await site();
  const member = await bootstrap(source.env, source.messages);
  const { post } = await publish(source.env, member, opening("临时内容"));
  const original = await snapshot(source.env);
  assert.ok(original);
  await erase(source.env, member, { kind: "post", id: post, confirm: true, fromTrash: false });
  const target = await isolated(source);
  await restoreSnapshot(target.env, original, target.boundary);
  await reopen(target.env);
  await sweepAfterFailedExport(t, target);
  assert.equal(await target.env.VAULT.head(original.key), null);
});
