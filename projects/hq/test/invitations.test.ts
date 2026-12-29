import assert from "node:assert/strict";
import { test } from "node:test";
import { home, join, requestCode, verifyCode } from "../src/admission.ts";
import { invitations, invite, revoke } from "../src/invitations.ts";
import { bootstrap, codeFor, site } from "./site.ts";

// #107 Admission and ADR 0016. Verification alone cannot spend a use.
test("two verified recipients race for one ordinary membership", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const { link } = await invite(env, orgAdmin, { note: "外拍组" });
  const invitation = new URL(link).pathname.split("/").at(-1);
  assert.ok(invitation);
  async function verify(email: string) {
    await requestCode(env, { email, invitation });
    const result = await verifyCode(env, { email, invitation, code: codeFor(messages, email) });
    assert.ok(result.proof);
    return result.proof;
  }
  const a = await verify("wang@example.org");
  const b = await verify("chen@example.org");
  const results = await Promise.allSettled([
    join(env, { proof: a, realName: "王宁", displayName: "小王" }),
    join(env, { proof: b, realName: "陈林" }),
  ]);
  const accepted = results.filter((r) => r.status === "fulfilled");
  assert.equal(accepted.length, 1);
  const landing = await home(env, accepted[0].value.session);
  assert.equal(landing.me.orgAdmin, false);
  assert.deepEqual(
    landing.spaces.map((s) => s.name),
    ["广场"],
  );
  const [record] = await invitations(env, orgAdmin);
  assert.deepEqual(record.redeemed, [landing.me.id]);
  assert.equal(record.state, "exhausted");
  assert.equal(record.note, "外拍组");
  await assert.rejects(invitations(env, accepted[0].value.session));
});

// #91, ADR 0016. A link and inbox verification bind to the same invitation at commit.
test("bound invitations mail the link without notes and can be revoked after verification", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const email = "chen@example.org";
  const { link, id } = await invite(env, orgAdmin, { email, note: "待定摄影师" });
  const message = messages.find((m) => m.to === email);
  assert.ok(message?.text?.includes(link), "missing email invitation");
  assert.ok(!JSON.stringify(message).includes("待定摄影师"));
  const invitation = new URL(link).pathname.split("/").at(-1);
  await requestCode(env, { email: "other@example.org", invitation });
  assert.equal(
    messages.some((m) => m.to === "other@example.org"),
    false,
  );
  await requestCode(env, { email, invitation });
  const { proof } = await verifyCode(env, { email, invitation, code: codeFor(messages, email) });
  assert.ok(proof);
  await revoke(env, orgAdmin, id);
  await assert.rejects(join(env, { proof, realName: "陈林" }));
  const [item] = await invitations(env, orgAdmin);
  assert.equal(item.state, "revoked");
  assert.deepEqual(item.redeemed, []);
});

// #107: issue with a short lifetime, redeem twice, check expiry at commit.
test("batch invitations enforce the selected limit and expire between proof and joining", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 1, 1) });
  const orgAdmin = await bootstrap(env, messages);
  const { id } = await invite(env, orgAdmin, { uses: 3, hours: 1 });
  for (const email of ["a@example.org", "b@example.org", "c@example.org"]) {
    const request = { email, invitation: id };
    await requestCode(env, request);
    const { proof } = await verifyCode(env, { ...request, code: codeFor(messages, email) });
    assert.ok(proof);
    if (email === "c@example.org") {
      t.mock.timers.tick(3600000);
      await assert.rejects(join(env, { proof, realName: "李清" }));
    } else await join(env, { proof, realName: "吴芸" });
  }
  const [record] = await invitations(env, orgAdmin);
  assert.equal(record.redeemed.length, 2);
  assert.equal(record.state, "expired");
});
