import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { after } from "node:test";
import { Miniflare } from "miniflare";
import type { Env } from "../cloudflare.config.ts";
import { join, requestCode, verifyCode } from "../src/admission.ts";
import { invite } from "../src/invitations.ts";

// Fail closed even if an asynchronous browser request outlives its provider fixture.
const nativeFetch = globalThis.fetch;
let outside = false;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    return nativeFetch(input, init);
  outside = true;
  throw new Error("Unexpected external request in isolated HQ checks");
};

const batchSize = 32;
const migrations = new URL("../migrations/", import.meta.url);
const rawMigration = readdirSync(migrations)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, migrations), "utf8"))
  .join("\n");
const tableOrder = [...rawMigration.matchAll(/CREATE TABLE\s+([a-z_]+)/gi)].map((m) => m[1]);
const migrationSql = rawMigration
  .split(";")
  .map((s) =>
    s
      .replace(/--[^\n]*/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  )
  .filter(Boolean)
  .map((s) => `${s};`)
  .join("\n");

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    // D1 exec() splits statements on newlines; hex-encode strings containing line breaks or NUL.
    if (/[\r\n\0]/.test(value)) {
      return `CAST(X'${Buffer.from(value, "utf8").toString("hex")}' AS TEXT)`;
    }
    return `'${value.replace(/'/g, "''")}'`;
  }
  throw new TypeError(`Unsupported D1 snapshot value type: ${typeof value}`);
}

export async function snapshot(db: Env["DB"]): Promise<string> {
  const results = await db.batch(
    tableOrder.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`)),
  );
  const lines: string[] = [];
  for (let i = 0; i < tableOrder.length; i++) {
    const entry = results[i];
    if (!entry || !Array.isArray(entry.results)) {
      throw new Error(`D1 snapshot query returned no results for table ${tableOrder[i]}`);
    }
    const rows = entry.results as Record<string, unknown>[];
    if (rows.length === 0) continue;
    const cols = Object.keys(rows[0]);
    for (const row of rows) {
      const vals = cols.map((c) => sqlLiteral(row[c])).join(",");
      lines.push(`INSERT OR REPLACE INTO ${tableOrder[i]}(${cols.join(",")}) VALUES (${vals});`);
    }
  }
  return lines.join("\n");
}
const runtimes: Miniflare[] = [];
let database = 0;
const databases = Object.fromEntries(
  Array.from({ length: batchSize }, (_, i) => [
    `DB${i}`,
    { type: "d1" as const, id: crypto.randomUUID() },
  ]),
);
const folder = mkdtempSync(path(tmpdir(), "hq-static-"));
copyFileSync("index.html", path(folder, "index.html"));
const buckets = Object.fromEntries(
  Array.from({ length: batchSize }, (_, i) => [
    `VAULT${i}`,
    { type: "r2" as const, name: crypto.randomUUID() },
  ]),
);
function localRuntime(directory: string) {
  return new Miniflare({
    enableDevRegistry: false,
    workers: [
      {
        config: {
          name: "local",
          compatibilityDate: "2026-12-17",
          manifest: {
            mainModule: "index.js",
            modulesRoot: "/",
            modules: { "index.js": { type: "esm", contents: "export default {}" } },
          },
          assets: {
            directory,
            htmlHandling: "none",
            hasUserWorker: true,
            runWorkerFirst: true,
          },
          env: { ...databases, ...buckets, ASSETS: { type: "assets" } },
        },
      },
    ],
  });
}
after(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.dispose()));
  rmSync(folder, { recursive: true, force: true });
  globalThis.fetch = nativeFetch;
  if (outside) throw new Error("External requests must use a documented provider fixture");
});

export async function site(assets = folder) {
  const slot = database++ % batchSize;
  if (slot === 0) runtimes.push(localRuntime(assets));
  const runtime = runtimes[runtimes.length - 1];
  const messages: Parameters<Env["EMAIL"]["send"]>[0][] = [];
  const service = await runtime.getBindings<
    Pick<Env, "ASSETS"> & Record<`VAULT${number}`, Env["VAULT"]>
  >();
  const env: Env = {
    ASSETS: service.ASSETS,
    VAULT: service[`VAULT${slot}`],
    MAINTENANCE: "open",
    MEDIA_ORIGIN: "https://media.hq.test",
    ORIGIN: "https://hq.test",
    DB: await runtime.getD1Database(`DB${slot}`),
    OWNER: "first@example.org",
    FROM: "hq@example.org",
    GOOGLE_REFRESH_TOKEN: "grant-for-test",
    GOOGLE_CLIENT_ID: "client",
    GOOGLE_CLIENT_SECRET: "client-secret",
    DRIVE_ROOT: "root-for-test",
    MAX_BYTES: "1073741824",
    KEY: crypto.randomUUID(),
    ORG_SHORT_NAME: "样例",
    // https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
    EMAIL: {
      async send(mail: EmailMessageBuilder | EmailMessage) {
        if (!("subject" in mail)) throw new Error("Expected structured mail");
        messages.push(mail);
        return { messageId: crypto.randomUUID() };
      },
    },
  };
  await env.DB.exec(migrationSql);
  return { env, messages };
}

export function codeFor(messages: Awaited<ReturnType<typeof site>>["messages"], email: string) {
  const code = messages.findLast((m) => m.to === email)?.text?.match(/\b[0-9]{6}\b/u)?.[0];
  if (!code) throw new Error("Missing verification code");
  return code;
}

export async function bootstrap(env: Env, messages: EmailMessageBuilder[]) {
  const email = env.OWNER;
  await requestCode(env, { email });
  const { proof } = await verifyCode(env, { email, code: codeFor(messages, email) });
  if (!proof) throw new Error("New installation expected");
  return (await join(env, { proof, realName: "李文" })).session;
}

export type Site = Awaited<ReturnType<typeof site>>;

export async function colleague(
  { env, messages }: Site,
  orgAdmin: string,
  email = "li@example.org",
  realName = "李澄",
) {
  const { id: invitation } = await invite(env, orgAdmin);
  await requestCode(env, { invitation, email });
  const { proof } = await verifyCode(env, { invitation, email, code: codeFor(messages, email) });
  if (!proof) throw new Error("Invitation expected");
  return (await join(env, { proof, realName })).session;
}

export async function org() {
  const setup = await site();
  const admin = await bootstrap(setup.env, setup.messages);
  return { ...setup, admin };
}

export async function pair(email?: string, realName?: string) {
  const setup = await org();
  const member = await colleague(setup, setup.admin, email, realName);
  return { ...setup, member };
}

// https://developers.cloudflare.com/r2/platform/limits/ and the Workers binding:
// writes can reject under contention. No dependency on specific error text.
export function noWrites(env: Env): Env {
  const VAULT = new Proxy(env.VAULT, {
    get(bucket, key) {
      if (key === "put")
        return async () => {
          throw new Error("Rate limited");
        };
      const method = Reflect.get(bucket, key);
      return typeof method === "function" ? method.bind(bucket) : method;
    },
  });
  return { ...env, VAULT };
}

export async function login({ env, messages }: Site, email: string) {
  await requestCode(env, { email });
  const { session } = await verifyCode(env, { email, code: codeFor(messages, email) });
  if (!session) throw new Error("Returning Member expected");
  return session;
}

// Interleave real operations at D1 batch boundaries without interpreting SQL or faking rollback.
export function observeBatches(
  env: Env,
  hooks: {
    before?: Record<number, () => Promise<unknown>>;
    after?: (statementCount: number, rowsRead: number) => void;
  },
): Env {
  let calls = 0;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          await hooks.before?.[++calls]?.();
          const outcome = await db.batch(statements);
          hooks.after?.(
            statements.length,
            outcome.reduce((sum, row) => sum + row.meta.rows_read, 0),
          );
          return outcome;
        };
      const method = Reflect.get(db, key);
      return typeof method === "function" ? method.bind(db) : method;
    },
  });
  return { ...env, DB };
}
