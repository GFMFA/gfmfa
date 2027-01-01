import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { home, requestCode, verifyCode } from "../src/admission.ts";
import { drive } from "../src/drive.ts";
import worker from "../src/index.ts";
import { invite } from "../src/invitations.ts";
import { mediaCode } from "../src/media.ts";
import {
  backup,
  gzipBytes,
  restoreSnapshot,
  sanitize,
  verifySnapshot,
} from "../src/operations/backup.ts";
import { audit, pause, reopen } from "../src/operations/control.ts";
import { posts, publish } from "../src/posts.ts";
import { createSpace } from "../src/spaces.ts";
import { begin } from "../src/transfer.ts";
import { bin, trash, trashItem } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { exchange, google, png, sendUpload, stored, upload } from "./provider.ts";
import { bootstrap, codeFor, login, site } from "./site.ts";

test("daily R2 backup writes one consistent gzipped JSON snapshot excluding ephemeral state", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 15, 8) });
  const orgAdmin = await bootstrap(env, messages);
  const room = await createSpace(env, orgAdmin, { name: "底片" });
  const invitation = await invite(env, orgAdmin, {
    email: "invited@example.org",
    note: "秘密邀请",
  });
  await publish(env, orgAdmin, opening("北门集合", room.id));
  google(t);
  await stored(env, orgAdmin, "样张.png", png);
  // Create ephemeral state: media grant, media session, draft handle, pending transfer, challenge, proof
  const grant = await mediaCode(env, orgAdmin);
  const mediaCookie = await exchange(env, orgAdmin);
  const draftUpload = await sendUpload(env, orgAdmin, "草稿图.png", png, { kind: "attachment" });
  const pendingTransfer = await begin(env, orgAdmin, upload("半截.png", png));
  await requestCode(env, { invitation: invitation.id, email: "invited@example.org" });
  const proof = await verifyCode(env, {
    invitation: invitation.id,
    email: "invited@example.org",
    code: codeFor(messages, "invited@example.org"),
  });
  await requestCode(env, { email: env.OWNER });

  await worker.scheduled({ scheduledTime: Date.now() }, env);
  const key = "backups/2027-01-15.json.gz";
  const obj = await env.VAULT.get(key);
  assert.ok(obj, `Expected daily backup at ${key}`);
  const rawBytes = new Uint8Array(await obj.arrayBuffer());
  const verified = await verifySnapshot(rawBytes);
  assert.equal(verified.version, 2);
  assert.equal(verified.date, "2027-01-15");

  const text = gunzipSync(rawBytes).toString("utf8");
  assert.match(text, /北门集合/);
  assert.match(text, /first@example.org/);
  assert.match(text, /样张\.png/);
  // Must omit ALL ephemeral credentials, invitations, proofs, challenges, transfers, and draft handles
  for (const secret of [
    orgAdmin,
    grant.code,
    mediaCookie.cookie.replace("__Host-media=", ""),
    invitation.id,
    proof.proof ?? "",
    pendingTransfer.id,
    draftUpload.handle ?? "",
    "秘密邀请",
    "草稿图.png",
    "半截.png",
  ]) {
    assert.ok(secret && !text.includes(secret), `Backup leaked ephemeral value: ${secret}`);
  }

  // Second scheduled run on the same UTC day skips rewriting the daily key
  const etagBefore = (await env.VAULT.head(key))?.etag;
  t.mock.timers.tick(5 * 60000);
  await worker.scheduled({ scheduledTime: Date.now() }, env);
  assert.equal((await env.VAULT.head(key))?.etag, etagBefore);

  // Corrupted, tampered, or schema-incomplete snapshots are rejected
  assert.equal(
    verified.tables.physical_objects.length,
    1,
    "Backup must exclude uploading and draft-only physical objects",
  );
  await assert.rejects(verifySnapshot(new Uint8Array([1, 2, 3, 4])), /Corrupted/);
  const tampered = JSON.parse(text);
  tampered.tables.members[0].real_name = "篡改";
  await assert.rejects(verifySnapshot(await gzipBytes(JSON.stringify(tampered))), /checksum/i);
  const tamperedMeta = JSON.parse(text);
  tamperedMeta.date = "2020-01-01";
  await assert.rejects(verifySnapshot(await gzipBytes(JSON.stringify(tamperedMeta))), /checksum/i);
  const missingKey = JSON.parse(text);
  delete missingKey.tables.members[0].bio;
  await assert.rejects(verifySnapshot(await gzipBytes(JSON.stringify(missingKey))), /schema/i);
  const incomplete = JSON.parse(text);
  delete incomplete.tables.posts;
  await assert.rejects(verifySnapshot(await gzipBytes(JSON.stringify(incomplete))), /missing/i);
});

test("cold restore validates foreign keys, clears ephemeral rows and expired Trash, and handles missing Drive originals", async (t) => {
  const source = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 2, 1, 10) });
  const orgAdmin = await bootstrap(source.env, source.messages);
  const remote = google(t);
  const livePost = await publish(source.env, orgAdmin, opening("保留主帖"));
  const doomedPost = await publish(source.env, orgAdmin, opening("过期主帖"));
  await trash(source.env, orgAdmin, { id: doomedPost.post, kind: "post" });
  const keptFile = await stored(source.env, orgAdmin, "还在.png", png);
  const missingFile = await stored(source.env, orgAdmin, "已删原件.png", png);
  const trashedFile = await stored(source.env, orgAdmin, "回收站文件.png", png);
  await trashItem(source.env, orgAdmin, { id: trashedFile.file, version: 1 });

  const receipt = await backup(source.env, Date.now(), false);
  assert.ok(receipt);

  // Delete one physical Drive object after the backup to simulate a missing Drive original
  const missingHandleRow = await source.env.DB.prepare(
    "SELECT physical_id FROM handles WHERE id = ?",
  )
    .bind(missingFile.handle)
    .first<{ physical_id: string }>();
  assert.ok(missingHandleRow);
  remote.objects.delete(missingHandleRow.physical_id);

  // Advance clock past 30-day Trash expiry
  t.mock.timers.tick(31 * 86400000);

  const target = await site();
  target.env.VAULT = source.env.VAULT;
  // Must refuse when MAINTENANCE is open or DB is not paused
  await assert.rejects(restoreSnapshot(target.env, receipt.key), /HQ_MAINTENANCE=closed/);
  const closedTarget = { ...target.env, MAINTENANCE: "closed" };
  await assert.rejects(restoreSnapshot(closedTarget, receipt.key), /Pause/);

  await pause(closedTarget, { incident: "restore" });
  const auditBefore = await audit(source.env, 0);
  const lastSeqBefore = auditBefore.at(-1)?.revision ?? 0;
  const restored = await restoreSnapshot(closedTarget, receipt.key, Date.now());
  assert.equal(restored.scrubbedTrash, 2);

  // Incomplete restore marker blocks both reopen and backup until replaced with a fresh restore
  await target.env.DB.prepare(
    "UPDATE installation SET incident = 'restore-incomplete' WHERE id = 1",
  ).run();
  await assert.rejects(reopen(target.env), /Restore did not finish cleanly/);
  await assert.rejects(backup(target.env, Date.now(), false), /incomplete restore/i);
  await target.env.DB.prepare("UPDATE installation SET incident = 'restore' WHERE id = 1").run();

  // Zero FK violations
  const fk = await target.env.DB.prepare("PRAGMA foreign_key_check").all();
  assert.deepEqual(fk.results, []);

  // Zero surviving ephemeral credentials, transfers, draft handles, or expired Trash
  for (const table of [
    "sessions",
    "media_sessions",
    "media_grants",
    "invitations",
    "challenges",
    "identity_proofs",
    "upload_transfers",
    "trash_posts",
    "trash_items",
  ]) {
    const count = await target.env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{
      n: number;
    }>();
    assert.equal(count?.n, 0, `Expected 0 rows in ${table} after restore`);
  }
  const draftCount = await target.env.DB.prepare(
    "SELECT count(*) AS n FROM handles WHERE kind = 'draft'",
  ).first<{ n: number }>();
  assert.equal(draftCount?.n, 0);

  await reopen(target.env);
  // Old session does not survive restore
  await assert.rejects(home(target.env, orgAdmin));
  const freshSession = await login(target, source.env.OWNER);
  const listedPosts = await posts(target.env, freshSession, { space: "commons" });
  assert.deepEqual(
    listedPosts.map((p) => p.id),
    [livePost.post],
  );
  assert.deepEqual(await bin(target.env, freshSession, { space: "commons" }), []);

  // Missing Drive original fails cleanly as HTTP 404 unavailable while other Drive items and uploads still work
  const listing = await drive(target.env, freshSession, { space: "commons" });
  assert.equal(listing.items.length, 2);
  const { origin, cookie } = await exchange(target.env, freshSession);
  const okMedia = await worker.fetch(
    new Request(`${origin}/m/${keptFile.handle}`, { headers: { cookie } }),
    target.env,
  );
  assert.equal(okMedia.status, 200);
  const missingMedia = await worker.fetch(
    new Request(`${origin}/m/${missingFile.handle}`, { headers: { cookie } }),
    target.env,
  );
  assert.equal(missingMedia.status, 404);
  const newUpload = await stored(target.env, freshSession, "恢复后新图.png", png);
  assert.ok(newUpload.file);
  await createSpace(target.env, freshSession, { name: "恢复后空间" });
  const auditAfter = await audit(target.env, lastSeqBefore);
  assert.ok(auditAfter.length > 0 && auditAfter[0].revision > lastSeqBefore);
});

test("sanitize after D1 Time Travel clears live credentials, outbox jobs, draft handles, and expired Trash", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 4, 1, 12) });
  const orgAdmin = await bootstrap(env, messages);
  google(t);
  const p = await publish(env, orgAdmin, opening("回收站帖子"));
  await trash(env, orgAdmin, { id: p.post, kind: "post" });
  const f = await stored(env, orgAdmin, "回收站文件.png", png);
  await trashItem(env, orgAdmin, { id: f.file, version: 1 });

  // Advance past 30-day Trash expiry, then create live unexpired credentials and a pending email retry
  t.mock.timers.tick(31 * 86400000);
  const liveSession = await login({ env, messages }, env.OWNER);
  const inv = await invite(env, liveSession, { email: "invitee@example.org" });
  await mediaCode(env, liveSession);
  await exchange(env, liveSession);
  await sendUpload(env, liveSession, "草稿.png", png, { kind: "attachment" });
  await begin(env, liveSession, upload("上传中.png", png));
  await requestCode(env, { invitation: inv.id, email: "invitee@example.org" });
  await verifyCode(env, {
    invitation: inv.id,
    email: "invitee@example.org",
    code: codeFor(messages, "invitee@example.org"),
  });
  const transientErr = Object.assign(new Error("rate limited"), { code: "E_RATE_LIMIT_EXCEEDED" });
  const failingEmailEnv: typeof env = {
    ...env,
    EMAIL: {
      async send() {
        throw transientErr;
      },
    },
  };
  await requestCode(failingEmailEnv, { email: env.OWNER });
  const dueChallenge = await env.DB.prepare("SELECT due_at FROM challenges WHERE id = ?")
    .bind(env.OWNER)
    .first<{ due_at: number | null }>();
  assert.ok(
    dueChallenge && dueChallenge.due_at !== null,
    "Expected pending outbox challenge before sanitize",
  );

  await assert.rejects(sanitize(env, Date.now()), /HQ_MAINTENANCE=closed/);
  const closedEnv = { ...env, MAINTENANCE: "closed" };
  await assert.rejects(sanitize(closedEnv, Date.now()), /Pause/);
  await pause(closedEnv, { incident: "restore" });
  const result = await sanitize(closedEnv, Date.now());
  assert.equal(result.clearedEphemeral, true);
  assert.equal(result.scrubbedTrash, 2);

  for (const table of [
    "sessions",
    "media_sessions",
    "media_grants",
    "invitations",
    "challenges",
    "identity_proofs",
    "upload_transfers",
    "trash_posts",
    "trash_items",
  ]) {
    const count = await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
    assert.equal(count?.n, 0, `Expected 0 rows in ${table} after sanitize`);
  }
  const drafts = await env.DB.prepare(
    "SELECT count(*) AS n FROM handles WHERE kind = 'draft'",
  ).first<{ n: number }>();
  assert.equal(drafts?.n, 0);

  await reopen(env);
  await assert.rejects(home(env, liveSession));
});
