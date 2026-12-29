import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import { retire, snapshot } from "../src/operations/backup.ts";
import { pause, reopen } from "../src/operations/control.ts";
import { checkpoint, restoreSnapshot } from "../src/operations/recovery.ts";
import { checkCold, saveCold, stageCold } from "../tools/cold.ts";
import { bootstrap, login, site } from "./site.ts";

// #107. A cold copy is an actual file outside the provider.
// https://nodejs.org/api/crypto.html#authenticated-encryption
test("the encrypted cold file verifies with its external key and rejects a truncated part", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hq-archive-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "one.hqc");
  const { env, messages } = await site();
  await bootstrap(env, messages);
  const receipt = await snapshot(env);
  assert.ok(receipt);
  const key = randomBytes(32);
  await saveCold(
    file,
    key,
    receipt,
    async (name) => (await (await env.VAULT.get(name))?.text()) ?? "",
  );
  const bytes = await readFile(file);
  assert.ok(bytes.length > 100);
  assert.equal(bytes.includes(env.OWNER), false);
  assert.equal(bytes.includes("李文"), false);
  assert.deepEqual(await checkCold(file, key), receipt);
  await assert.rejects(checkCold(file, randomBytes(32)));
  await writeFile(file, bytes.subarray(0, bytes.length - 7));
  await assert.rejects(checkCold(file, key));
});

// #107. The offline copy remains usable after the online snapshot rotates away.
test("an operator can stage a verified cold copy after daily rotation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hq-restore-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "backup.hqc");
  const { env, messages } = await site();
  const token = await bootstrap(env, messages);
  const me = (await home(env, token)).me.id;
  const before = await snapshot(env);
  assert.ok(before);
  const key = randomBytes(32);
  await saveCold(
    file,
    key,
    before,
    async (name) => (await (await env.VAULT.get(name))?.text()) ?? "",
  );
  for (let i = 1; i <= 7; i++) await snapshot(env, Date.now() + i * 86400000, true);
  await retire(env);
  await pause(env, { incident: "transfer" });
  const proof = await checkpoint(env);
  const target = await site();
  target.env.VAULT = env.VAULT;
  await pause(target.env, { incident: "restore" });
  const staged = await stageCold(file, key, async (name, body) => {
    await env.VAULT.put(name, body);
  });
  const original = await (await env.VAULT.get(staged.key))?.json<{ parts: { key: string }[] }>();
  assert.ok(original);
  await restoreSnapshot(target.env, staged, proof);
  for (const name of [staged.key, ...original.parts.map((part) => part.key)]) {
    assert.equal(!!(await env.VAULT.head(name)), false);
  }
  await reopen(target.env);
  const fresh = await login(target, env.OWNER);
  assert.equal((await home(target.env, fresh)).me.id, me);
});
