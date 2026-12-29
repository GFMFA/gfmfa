import assert from "node:assert/strict";
import { test } from "node:test";
import { copy, copyPlan } from "../src/copy.ts";
import worker from "../src/index.ts";
import { eraseItem, trashItem } from "../src/trash.ts";
import { app, google, png, stored, upload } from "./provider.ts";
import { bootstrap, site } from "./site.ts";

// ADR 0013, ADR 0015. Quarantine lasts 24 hours. Observe only the external Drive.
// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/delete
test("collection keeps copies and Trash, then waits through quarantine before deletion", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1, 12) });
  const token = await bootstrap(env, messages);
  const remote = google(t);
  const file = await stored(env, token, "现场.png", png);
  const dest = { space: "commons", handle: file.handle };
  const plan = await copyPlan(env, token, dest);
  const other = await copy(env, token, {
    ...dest,
    name: "定稿.png",
    operation: crypto.randomUUID(),
    audience: plan.audience,
    confirmed: false,
  });
  const sweep = async (minutes: number) => {
    t.mock.timers.tick(minutes * 60000);
    await worker.scheduled({ scheduledTime: Date.now() }, env);
  };
  await eraseItem(env, token, { id: file.file, version: 1, confirm: true, fromTrash: false });
  await sweep(15);
  await sweep(24 * 60);
  assert.equal(remote.objects.size, 1);
  const receipt = await trashItem(env, token, { id: other.id, version: 1 });
  await sweep(15);
  await sweep(24 * 60);
  assert.equal(remote.objects.size, 1);
  await eraseItem(env, token, { id: other.id, confirm: true, ...receipt, fromTrash: true });
  await sweep(15);
  await sweep(24 * 60 - 15);
  assert.equal(remote.objects.size, 1);
  await sweep(15);
  assert.equal(remote.objects.size, 0);
});

// #107. A stalled cleanup must yield to a new claim. A late provider object can still be collected.
// https://developers.google.com/workspace/drive/api/guides/handle-errors#429_errors
test("a superseded sweep skips its old claim and later reconciles retired uploads", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 4, 1, 8) });
  const token = await bootstrap(env, messages);
  const options: { hold?: () => Promise<void>; throttle?: boolean } = {};
  const cloud = google(t, options);
  for (const name of ["草稿", "样图"]) {
    const file = await stored(env, token, name, png);
    await eraseItem(env, token, { id: file.file, version: 1, confirm: true, fromTrash: false });
  }
  const originals = new Map(cloud.objects);
  const sweep = (minutes: number) => {
    t.mock.timers.tick(minutes * 60000);
    return worker.scheduled({ scheduledTime: Date.now() }, env);
  };
  await sweep(15);
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  options.hold = async () => {
    options.hold = undefined;
    arrived.resolve();
    await release.promise;
  };
  const delayed = sweep(24 * 60);
  await arrived.promise;
  await sweep(15);
  assert.equal(cloud.objects.size, 0);
  for (const [id, bytes] of originals) cloud.objects.set(id, bytes);
  release.resolve();
  await delayed;
  assert.equal(cloud.objects.size, 2);
  options.throttle = true;
  await sweep(24 * 60);
  options.throttle = false;
  await sweep(15);
  assert.equal(cloud.objects.size, 2);
  await sweep(15);
  assert.equal(cloud.objects.size, 0);
});

// #107. A system-held export pins the old avatar through rotation, then quarantine starts.
test("a pinned avatar survives until the last referencing snapshot rotates", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 1, 1) });
  const token = await bootstrap(env, messages);
  const remote = google(t);
  const client = app(env, token);
  async function avatar() {
    const file = { ...upload("头像.png", png), kind: "avatar" };
    await client.post("begin", file);
    await client.put(file.id, `bytes 0-${png.length - 1}/${png.length}`, png);
  }
  const tick = async (minutes: number) => {
    t.mock.timers.tick(minutes * 60000);
    await worker.scheduled({ scheduledTime: Date.now() }, env);
  };
  await avatar();
  await tick(0);
  await avatar();
  await tick(15);
  for (let i = 1; i <= 7; i++) {
    await tick(i === 1 ? 1425 : 1440);
    assert.equal(remote.objects.size, 2);
  }
  await tick(15);
  await tick(1440);
  assert.equal(remote.objects.size, 1);
});

// #107. Unpublished drafts hold their uploads for seven days, followed by quarantine.
// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/delete
test("a draft upload eventually releases its bytes without touching a published File", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 2, 1, 12) });
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const remote = google(t);
  await stored(env, orgAdmin, "常用图.png", png);
  const published = [...remote.objects.keys()];
  const client = app(env, orgAdmin);
  const draft = { ...upload("草稿图.png", png), kind: "attachment" };
  assert.ok((await client.post("begin", draft)).ok);
  assert.ok((await client.put(draft.id, "bytes 0-67/68", png)).ok);
  const tick = async (days: number) => {
    t.mock.timers.tick(days * 86400000);
    await worker.scheduled({ scheduledTime: Date.now() }, env);
  };
  await tick(0);
  await tick(6);
  assert.equal(remote.objects.size, 2);
  await tick(1);
  assert.equal(remote.objects.size, 2);
  await tick(1);
  assert.deepEqual([...remote.objects.keys()], published);
});
