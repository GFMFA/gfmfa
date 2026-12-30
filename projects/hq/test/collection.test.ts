import assert from "node:assert/strict";
import { test } from "node:test";
import { copy, copyPlan } from "../src/copy.ts";
import worker, { runScheduled } from "../src/index.ts";
import { eraseItem, trashItem } from "../src/trash.ts";
import { google, png, sendUpload, stored } from "./provider.ts";
import { bootstrap, org, site } from "./site.ts";

// #160 Acceptance Criterion #8: 3 bounded states (uploading, live, deleting),
// Drive 404 health check, and 0 Drive API calls across 5 daily sweeps after confirmed deletion.
test("binary GC protects copies and Trash, deletes row on confirmed removal, and emits zero calls over 5 daily sweeps", async (t) => {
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
  await sweep(5);
  assert.equal(remote.objects.size, 1, "Copy still references physical object");

  const receipt = await trashItem(env, token, { id: other.id, version: 1 });
  await sweep(5);
  assert.equal(remote.objects.size, 1, "Trashed item still references physical object");

  await eraseItem(env, token, { id: other.id, confirm: true, ...receipt, fromTrash: true });
  await sweep(5);
  assert.equal(remote.objects.size, 0, "Unreferenced physical object deleted on Drive");

  const remainingRows = await env.DB.prepare("SELECT count(*) AS n FROM physical_objects").first<{
    n: number;
  }>();
  assert.equal(remainingRows?.n, 0, "Retired physical_objects row must be deleted");

  // Count Google Drive API calls over 5 consecutive daily sweeps: must be strictly 0.
  let driveCalls = 0;
  const wrappedFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("googleapis.com")) driveCalls++;
    return wrappedFetch(input, init);
  });
  for (let day = 1; day <= 5; day++) {
    await sweep(24 * 60);
  }
  assert.equal(driveCalls, 0, "Five consecutive daily sweeps must emit zero Drive API calls");
});

// Drive 404 must verify OAuth + root-folder health before confirming deletion and removing the row.
test("Drive 404 checks OAuth and root-folder health before deleting the physical object row", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 1, 1, 12) });
  const token = await bootstrap(env, messages);
  const remote = google(t);
  const file = await stored(env, token, "孤本.png", png);
  const physicalId = [...remote.objects.keys()][0];
  await eraseItem(env, token, { id: file.file, version: 1, confirm: true, fromTrash: false });
  // Simulate Drive already missing the file (404 on DELETE)
  remote.objects.delete(physicalId);

  let failRootCheck = true;
  let healthChecks = 0;
  const baseFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes(`files/${env.DRIVE_ROOT}`)) {
      healthChecks++;
      if (failRootCheck) return new Response(null, { status: 403 });
    }
    return baseFetch(input, init);
  });

  // Unhealthy root check -> keep row in 'deleting' state and retry later
  t.mock.timers.tick(5 * 60000);
  await worker.scheduled({ scheduledTime: Date.now() }, env);
  assert.equal(healthChecks, 1);
  const stillDeleting = await env.DB.prepare(
    "SELECT state, failures FROM physical_objects WHERE id = ?",
  )
    .bind(physicalId)
    .first<{ state: string; failures: number }>();
  assert.equal(stillDeleting?.state, "deleting");
  assert.equal(stillDeleting?.failures, 1);

  // Healthy root check on retry -> confirm deletion and delete row
  failRootCheck = false;
  t.mock.timers.tick(60 * 60000);
  await worker.scheduled({ scheduledTime: Date.now() }, env);
  assert.equal(healthChecks, 2);
  const afterConfirm = await env.DB.prepare("SELECT id FROM physical_objects WHERE id = ?")
    .bind(physicalId)
    .first();
  assert.equal(afterConfirm, null);
});

// Stalled cleanup yields to a newer claim and throttled deletes back off cleanly.
test("a superseded sweep skips its old claim and throttled deletes retry cleanly", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 4, 1, 8) });
  const token = await bootstrap(env, messages);
  const options: { hold?: () => Promise<void>; throttle?: boolean } = {};
  const cloud = google(t, options);
  for (const name of ["草稿", "样图"]) {
    const file = await stored(env, token, name, png);
    await eraseItem(env, token, { id: file.file, version: 1, confirm: true, fromTrash: false });
  }
  const sweep = (minutes: number) => {
    t.mock.timers.tick(minutes * 60000);
    return worker.scheduled({ scheduledTime: Date.now() }, env);
  };
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  options.hold = async () => {
    options.hold = undefined;
    arrived.resolve();
    await release.promise;
  };
  const delayed = sweep(5);
  await arrived.promise;
  await sweep(15);
  assert.equal(cloud.objects.size, 0);
  release.resolve();
  await delayed;

  // Throttled upload delete backs off and then succeeds
  const third = await stored(env, token, "重试.png", png);
  await eraseItem(env, token, { id: third.file, version: 1, confirm: true, fromTrash: false });
  options.throttle = true;
  await sweep(5);
  assert.equal(cloud.objects.size, 1);
  options.throttle = false;
  await sweep(15);
  assert.equal(cloud.objects.size, 1);
  await sweep(30);
  assert.equal(cloud.objects.size, 0);
});

// Unpublished drafts hold their uploads for seven days, then GC collects them.
test("a draft upload eventually releases its bytes without touching a published File", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 2, 1, 12) });
  const { env, admin: orgAdmin } = await org();
  const remote = google(t);
  await stored(env, orgAdmin, "常用图.png", png);
  const published = [...remote.objects.keys()];
  await sendUpload(env, orgAdmin, "草稿图.png", png, { kind: "attachment" });
  const tick = async (days: number) => {
    t.mock.timers.tick(days * 86400000);
    await worker.scheduled({ scheduledTime: Date.now() }, env);
  };
  await tick(0);
  await tick(6);
  assert.equal(remote.objects.size, 2);
  await tick(1);
  assert.deepEqual([...remote.objects.keys()], published);
});

// #160 Acceptance Criterion #8: error thrown in any one of the 4 scheduled Cron tasks
// never prevents the other 3 tasks from running.
test("an error in any single scheduled Cron task does not block the other three tasks", async () => {
  const { env } = await org();
  const taskNames = ["emails", "trash", "gc", "backup"] as const;
  for (const failing of taskNames) {
    const ran: string[] = [];
    await runScheduled(Date.now(), env, {
      emails: async () => {
        if (failing === "emails") throw new Error("emails boom");
        ran.push("emails");
      },
      trash: async () => {
        if (failing === "trash") throw new Error("trash boom");
        ran.push("trash");
      },
      gc: async () => {
        if (failing === "gc") throw new Error("gc boom");
        ran.push("gc");
      },
      backup: async () => {
        if (failing === "backup") throw new Error("backup boom");
        ran.push("backup");
      },
    });
    assert.deepEqual(
      ran,
      taskNames.filter((name) => name !== failing),
      `Failure in "${failing}" must not prevent the other three tasks from running`,
    );
  }
});
