import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/worker.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
    }
  }
}
export const admin = "owner@example.test";
export async function api() {
  await reset();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  const mail: { to: string; subject: string; text: string }[] = [];
  const jobs: import("../src/events.ts").Job[] = [];
  const bindings = {
    WEBHOOK: "hook",
    GRACE: "86400",
    EVENTS: {
      async send(job: (typeof jobs)[number]) {
        jobs.push(job);
      },
    },
    DB: env.DB,
    ORIGIN: "https://portal.test",
    OWNER: admin,
    DRIVE_CLIENT: "a",
    DRIVE_SECRET: "b",
    DRIVE_REFRESH: "c",
    DRIVE_ROOT: "root",
    MAX_BYTES: "1000000000",
    REPO: "demo/work",
    CLIENT: "test",
    CLIENT_SECRET: "fixture",
    APP_KEY: "",
    INSTALLATION: "1",
    KEY: "a".repeat(32),
    FROM: "mail@notify.example.test",
    SENDER: "Portal",
    EMAIL: {
      async send(message: (typeof mail)[number]) {
        mail.push(message);
      },
    },
  };
  async function request(path: string, body?: unknown, cookie = "") {
    return worker.fetch(
      new Request(bindings.ORIGIN + path, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers: { origin: bindings.ORIGIN, "content-type": "application/json", cookie },
      }),
      bindings,
    );
  }
  async function challenge(email = admin, invite = "") {
    const r = await request("/auth/start", { email, invite });
    if (!r.ok) throw Error(await r.text());
    return {
      email,
      code: mail.at(-1)?.subject.match(/\d{6}/)?.[0],
      name: "Example",
      real: "Member",
    };
  }
  async function login(email = admin, invite = "") {
    const r = await request("/auth/verify", await challenge(email, invite));
    if (!r.ok) throw Error(await r.text());
    return r.headers.get("set-cookie")?.split(";")[0] ?? "";
  }
  return { jobs, request, mail, challenge, login, bindings };
}
