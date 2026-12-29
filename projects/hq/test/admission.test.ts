import assert from "node:assert/strict";
import { test } from "node:test";
import { home, join, requestCode, verifyCode } from "../src/admission.ts";
import { bootstrap, codeFor, site } from "./site.ts";

// #107 Admission, #92, #94. Only the recipient gets the code.
test("the configured first Member receives a six-digit code in a branded email", async () => {
  const { env, messages } = await site();
  const response = await requestCode(env, { email: "first@example.org" });
  const [mail] = messages;
  assert.ok(mail, "verification email missing");
  assert.equal(mail.to, "first@example.org");
  assert.match(mail.subject, /样例 HQ/);
  const code = mail.text?.match(/\b[0-9]{6}\b/u)?.[0];
  assert.ok(code);
  assert.ok(!JSON.stringify(response).includes(code));
});

// #107 Bootstrap and ADR 0015. Two completions race in local D1.
test("one verified recipient establishes Commons and one Org Admin exactly once", async () => {
  const { env, messages } = await site();
  const email = env.OWNER;
  await requestCode(env, { email });
  const claim = await verifyCode(env, { email, code: codeFor(messages, email) });
  const { proof } = claim;
  assert.ok(proof);
  const submit = () => join(env, { proof, realName: "李文" });
  const outcomes = await Promise.allSettled([submit(), submit()]);
  const accepted = outcomes.filter((r) => r.status === "fulfilled");
  assert.equal(accepted.length, 1);
  const landing = await home(env, accepted[0].value.session);
  assert.equal(landing.me.orgAdmin, true);
  assert.deepEqual(
    landing.spaces.map((s) => s.name),
    ["广场"],
  );
});

// #107 Admission. Configuration is not the bootstrap seal.
test("restarting with a different first address cannot reopen admission", async () => {
  const { env, messages } = await site();
  const first = await bootstrap(env, messages);
  const restart = { ...env, OWNER: "other@example.org" };
  const denied = await requestCode(restart, { email: restart.OWNER });
  const known = await requestCode(restart, { email: env.OWNER });
  assert.deepEqual(denied, known);
  assert.equal(messages.filter((m) => m.to === restart.OWNER).length, 0);
  const result = await verifyCode(restart, {
    email: env.OWNER,
    code: codeFor(messages, env.OWNER),
  });
  assert.ok(result.session);
  assert.equal((await home(restart, result.session)).me.id, (await home(restart, first)).me.id);
});

// #107 requires bounded attempts and resends, expiry and single use.
test("codes have a cooldown, expire and stop working after five mistakes", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) });
  const email = env.OWNER;
  const send = () => requestCode(env, { email });
  const verify = (code: string) => verifyCode(env, { email, code });
  await send();
  const original = codeFor(messages, email);
  await send();
  assert.equal(messages.length, 1);
  t.mock.timers.tick(60_000);
  await send();
  assert.equal(messages.length, 2);
  const newer = codeFor(messages, email);
  await assert.rejects(verify(original), /验证码/);
  for (let i = 0; i < 4; i++)
    await assert.rejects(verify(newer === "123456" ? "654321" : "123456"), /验证码/);
  await assert.rejects(verify(newer), /验证码/);
  t.mock.timers.tick(60_000);
  await send();
  const expired = codeFor(messages, email);
  t.mock.timers.tick(600_000);
  await assert.rejects(verify(expired), /验证码/);
  await send();
  const valid = codeFor(messages, email);
  await verify(valid);
  await assert.rejects(verify(valid), /验证码/);
});
