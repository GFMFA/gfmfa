import assert from "node:assert/strict";
import { test } from "node:test";
import { app, google, upload } from "./provider.ts";
import { bootstrap, site } from "./site.ts";

// #107. Use the actual upload boundary, including same-origin credentials and byte ranges.
// See provider.ts for the independent protocol examples.
test("a verified final chunk publishes one File without exposing provider addresses", async (t) => {
  const { env, messages } = await site();
  const client = app(env, await bootstrap(env, messages));
  google(t);
  const data = new TextEncoder().encode("hello");
  const file = upload("随记.txt", data);
  const start = await client.post("begin", file);
  assert.equal(start.status, 200);
  assert.doesNotMatch(
    await start.text(),
    /provider-|grant-for-test|upload_id|googleapis|local-access/,
  );
  const send = () => client.put(file.id, "bytes 0-4/5", data);
  const result = await send();
  assert.equal(result.status, 200);
  const response = await result.json<{ complete: boolean; file: string }>();
  assert.equal(response.complete, true);
  assert.ok(response.file);
  assert.doesNotMatch(JSON.stringify(response), /provider-|upload_id|googleapis|local-access/);
  assert.equal((await (await send()).json<{ file: string }>()).file, response.file);
  const listing = await client.post("drive", { space: "commons" });
  const rows = await listing.json<{ items: { name: string; bytes: number; id: string }[] }>();
  assert.deepEqual(
    rows.items.map((row) => [row.name, row.bytes, row.id]),
    [["随记.txt", 5, response.file]],
  );
});

// https://developers.google.com/workspace/drive/api/guides/manage-uploads#resume-upload
// The service accepted the first 256 KiB before a 503. The next byte is 262144.
test("a failed 8 MiB relay resumes at the provider's acknowledged prefix", async (t) => {
  const { env, messages } = await site();
  const client = app(env, await bootstrap(env, messages));
  google(t, { interrupt: 262144 });
  const data = new Uint8Array(8388609).fill(97);
  data[8388608] = 98;
  const file = upload("扫描.bin", data);
  assert.equal((await client.post("begin", file)).status, 200);
  const first = await client.put(file.id, "bytes 0-8388607/8388609", data.slice(0, 8388608));
  assert.equal(first.ok, false);
  const resume = await client.post("resume", file);
  assert.equal(resume.status, 200);
  assert.equal((await resume.json<{ offset: number }>()).offset, 262144);
  const last = await client.put(file.id, "bytes 262144-8388608/8388609", data.slice(262144));
  assert.equal((await last.json<{ complete: boolean }>()).complete, true);
});

// https://developers.google.com/workspace/drive/api/guides/create-file#use_a_pre-generated_id_to_upload_files
// #107. An expired session followed by a 409 must not be mistaken for success without both proofs.
test("409 reconciliation requires exact size and SHA-256, including after a lost response", async (t) => {
  const { env, messages } = await site();
  const client = app(env, await bootstrap(env, messages));
  const options: { lost?: boolean; proof?: "size" | "digest" | "missing" | "verified" } = {
    lost: true,
  };
  google(t, options);
  const data = new TextEncoder().encode("hello");
  const file = upload("目录.txt", data);
  await client.post("begin", file);
  assert.equal((await client.put(file.id, "bytes 0-4/5", data)).ok, false);
  for (const proof of ["size", "digest", "missing"] as const) {
    options.proof = proof;
    assert.equal((await client.post("resume", file)).ok, false);
    const rows = await client.post("drive", { space: "commons" });
    assert.deepEqual((await rows.json<{ items: unknown[] }>()).items, []);
  }
  options.proof = "verified";
  const result = await client.post("resume", file);
  assert.equal(result.status, 200);
  assert.equal((await result.json<{ complete: boolean }>()).complete, true);
});

// #107 and manage-uploads: a 308 with no Range has acknowledged zero bytes.
test("a partial batch persists across restart, verifies reselection and can be closed", async (t) => {
  const { env, messages } = await site();
  const token = await bootstrap(env, messages);
  const options: { interrupt?: number } = {};
  google(t, options);
  const client = app(env, token);
  const data = new TextEncoder().encode("hello");
  const first = upload("已完成.txt", data);
  const second = { ...upload("待续.txt", data), batch: first.batch };
  await client.post("begin", first);
  await client.put(first.id, "bytes 0-4/5", data);
  options.interrupt = 0;
  await client.post("begin", second);
  assert.equal((await client.put(second.id, "bytes 0-4/5", data)).ok, false);
  const again = app({ ...env }, token);
  const progress = async () => {
    const result = await again.post("pending", { space: "commons" });
    assert.equal(result.status, 200);
    return result.json<{ id: string; batch: string; offset: number }[]>();
  };
  assert.deepEqual(
    (await progress()).map((r) => [r.id, r.batch, r.offset]),
    [[second.id, first.batch, 0]],
  );
  const wrong = await again.post("resume", { ...second, sha256: "0".repeat(64) });
  assert.equal(wrong.status, 409);
  const start = await again.post("resume", second);
  assert.equal((await start.json<{ offset: number }>()).offset, 0);
  await again.post("closeBatch", { space: "commons", batch: first.batch });
  assert.deepEqual(await progress(), []);
  assert.equal((await again.put(second.id, "bytes 0-4/5", data)).ok, false);
  const listed = await again.post("drive", { space: "commons" });
  assert.deepEqual(
    (await listed.json<{ items: { name: string }[] }>()).items.map((row) => row.name),
    ["已完成.txt"],
  );
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/about
// https://developers.google.com/workspace/drive/api/guides/handle-errors#storageQuotaExceeded
test("physical capacity errors disclose neither account usage nor provider details", async (t) => {
  const { env, messages } = await site();
  env.MAX_BYTES = "5";
  const token = await bootstrap(env, messages);
  const client = app(env, token);
  const options = { full: false };
  google(t, options);
  const data = new TextEncoder().encode("hello");
  const first = upload("登记单", data);
  assert.equal((await client.post("begin", { ...first, bytes: 6 })).status, 413);
  assert.equal((await client.post("begin", first)).status, 200);
  options.full = true;
  const check = async (response: Response) => {
    assert.equal(response.ok, false);
    const result = await response.text();
    assert.match(result, /存储空间不足/);
    assert.doesNotMatch(result, /16106127360|8192|storageQuota|Google/);
  };
  await check(await client.post("begin", upload("新文件", data)));
  await check(await client.put(first.id, "bytes 0-4/5", data));
  assert.equal((await client.post("drive", { space: "commons" })).status, 200);
});

// #107. Incomplete batches outlive the relay lease. Reselect the original and restart safely.
// https://developers.google.com/workspace/drive/api/guides/manage-uploads#resumable
test("an expired relay can restart after a matching reselection without losing its batch", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 2, 3, 10) });
  const { env, messages } = await site();
  const token = await bootstrap(env, messages);
  const client = app(env, token);
  google(t);
  const bytes = new TextEncoder().encode("again");
  const item = upload("待上传.txt", bytes);
  assert.ok((await client.post("begin", item)).ok);
  t.mock.timers.tick(25 * 3600000);
  assert.equal((await client.put(item.id, "bytes 0-4/5", bytes)).status, 409);
  const rejected = await client.post("resume", { ...item, sha256: "a".repeat(64) });
  assert.equal(rejected.status, 409);
  const resumed = await client.post("resume", item);
  assert.equal(resumed.status, 200);
  const progress = await resumed.json<{ id: string; batch: string; offset: number }>();
  assert.deepEqual([progress.id, progress.batch, progress.offset], [item.id, item.batch, 0]);
  assert.ok((await client.put(item.id, "bytes 0-4/5", bytes)).ok);
  assert.deepEqual(await (await client.post("pending", { space: "commons" })).json(), []);
  const files = await (await client.post("drive", { space: "commons" })).json<{
    items: { name: string }[];
  }>();
  assert.deepEqual(
    files.items.map((row) => row.name),
    ["待上传.txt"],
  );
});

// #107. Even a retried initiation cannot restart an already published and erased upload.
test("an erased upload refuses delayed initiation and bytes for the old transfer", async (t) => {
  const { env, messages } = await site();
  const client = app(env, await bootstrap(env, messages));
  google(t);
  const bytes = new TextEncoder().encode("hello");
  const input = upload("记录.txt", bytes);
  assert.ok((await client.post("begin", input)).ok);
  const send = () => client.put(input.id, "bytes 0-4/5", bytes);
  const { file } = await (await send()).json<{ file: string }>();
  assert.ok(
    (await client.post("eraseItem", { id: file, version: 1, confirm: true, fromTrash: false })).ok,
  );
  assert.equal((await client.post("begin", input)).ok, false);
  assert.equal((await send()).ok, false);
  const list = await client.post("drive", { space: "commons" });
  assert.deepEqual((await list.json<{ items: unknown[] }>()).items, []);
});
