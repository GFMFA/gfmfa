import assert from "node:assert/strict";
import { test } from "node:test";
import { home, requestCode } from "../src/admission.ts";
import worker from "../src/index.ts";
import { invite, revoke } from "../src/invitations.ts";
import { startOperatorRecovery } from "../src/operations/account.ts";
import { pause } from "../src/operations/control.ts";
import { bootstrap, codeFor, site } from "./site.ts";

// https://developers.cloudflare.com/email-service/api/send-emails/workers-api/#error-handling
// #107 Outbox. No assumption about the provider's quota reset time.
test("a deferred code survives restart and is sent once before expiry", async () => {
  const { env, messages } = await site();
  const limited = {
    ...env,
    EMAIL: {
      async send() {
        throw Object.assign(new Error("Daily sending quota reached"), {
          code: "E_DAILY_LIMIT_EXCEEDED",
        });
      },
    },
  };
  const now = Date.now();
  await requestCode(limited, { email: env.OWNER });
  await worker.scheduled({ scheduledTime: now + 1000 }, env);
  assert.equal(messages.length, 0);
  await worker.scheduled({ scheduledTime: now + 5 * 60000 }, env);
  await worker.scheduled({ scheduledTime: now + 6 * 60000 }, env);
  assert.equal(messages.length, 1);
  assert.ok(codeFor(messages, env.OWNER));
});

// The same Workers API documents E_INTERNAL_SERVER_ERROR as transient.
test("transient failures back off and a replacement cancels pending mail", async (t) => {
  const { env, messages } = await site();
  const start = Date.UTC(2027, 1, 1);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const unavailable = {
    ...env,
    EMAIL: {
      async send() {
        throw Object.assign(new Error("Email Service temporarily unavailable"), {
          code: "E_INTERNAL_SERVER_ERROR",
        });
      },
    },
  };
  const tick = (n: number, service = env) =>
    worker.scheduled({ scheduledTime: start + n * 60000 }, service);
  await requestCode(unavailable, { email: env.OWNER });
  await tick(1, unavailable);
  await tick(2);
  assert.equal(messages.length, 0);
  await tick(3);
  assert.equal(messages.length, 1);
  t.mock.timers.tick(4 * 60000);
  await requestCode(unavailable, { email: env.OWNER });
  t.mock.timers.tick(60000);
  await requestCode(env, { email: env.OWNER });
  await tick(7);
  assert.equal(messages.length, 2);
});

// #107: check eligibility again when a deferred invitation becomes due.
test("deferred invitations survive a restart but revoked invitations stay silent", async () => {
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const offline = {
    ...env,
    EMAIL: {
      async send() {
        throw Object.assign(new Error("Rate limited"), { code: "E_RATE_LIMIT_EXCEEDED" });
      },
    },
  };
  const cancelled = await invite(offline, orgAdmin, { email: "old@example.org" });
  const valid = await invite(offline, orgAdmin, { email: "new@example.org" });
  await revoke(env, orgAdmin, cancelled.id);
  await worker.scheduled({ scheduledTime: Date.now() + 2 * 60000 }, { ...env });
  assert.deepEqual(
    messages.slice(1).map((m) => m.to),
    ["new@example.org"],
  );
  assert.ok(messages[1].text?.includes(valid.link));
});

// https://developers.cloudflare.com/email-service/api/send-emails/workers-api/#error-handling
// During suspension only the operator recovery challenge can leave the outbox.
test("a paused site retries operator recovery without releasing ordinary mail", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 3, 12, 1) });
  const { env, messages } = await site();
  const orgAdmin = await bootstrap(env, messages);
  const id = (await home(env, orgAdmin)).me.id;
  const limited = {
    ...env,
    EMAIL: {
      async send() {
        throw Object.assign(new Error("Temporary failure"), { code: "E_INTERNAL_SERVER_ERROR" });
      },
    },
  };
  await invite(limited, orgAdmin, { email: "next@example.org" });
  await pause(env, { incident: id });
  const email = "owner2@example.org";
  await startOperatorRecovery(limited, {
    member: id,
    operator: crypto.randomUUID(),
    verified: true,
    email,
  });
  t.mock.timers.tick(2 * 60000);
  await worker.scheduled({ scheduledTime: Date.now() }, { ...env });
  assert.deepEqual(
    messages.slice(1).map((m) => m.to),
    [email],
  );
  assert.ok(codeFor(messages, email));
});
