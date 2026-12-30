import { z } from "zod";
import type { Env } from "../cloudflare.config.ts";
import { runOperatorAction } from "./operator.ts";

function required(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name];
  if (!value) throw new Error(`Set ${name} first.`);
  return value;
}

interface BoundStmt {
  sql: string;
  params: unknown[];
}

function createRestEnv(env: NodeJS.ProcessEnv): Env {
  const account = required(env, "CLOUDFLARE_ACCOUNT_ID");
  const token = required(env, "CLOUDFLARE_API_TOKEN");
  if (!/^[a-f0-9]{32}$/i.test(account)) throw new Error("Check CLOUDFLARE_ACCOUNT_ID.");
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;

  async function api(
    path: string,
    method: string,
    body?: string | Uint8Array,
    contentType = "application/json",
  ) {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers["Content-Type"] = contentType;
    const response = await fetch(base + path, {
      method,
      body: body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : body,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      headers,
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(
        `Cloudflare returned HTTP ${response.status}. Check the account and token scope.`,
      );
    }
    return response;
  }

  async function execSql(sql: string, params: unknown[]) {
    const database = required(env, "HQ_D1_ID");
    const response = await api(
      `/d1/database/${encodeURIComponent(database)}/query`,
      "POST",
      JSON.stringify({ sql, params }),
    );
    if (!response.ok) {
      throw new Error("D1 query failed. Check HQ_D1_ID and token permissions.");
    }
    const parsed = z
      .object({
        success: z.literal(true),
        result: z
          .array(
            z.object({
              success: z.literal(true),
              results: z.array(z.record(z.string(), z.unknown())),
              meta: z.record(z.string(), z.unknown()).optional(),
            }),
          )
          .length(1),
      })
      .safeParse(await response.json());
    if (!parsed.success) {
      throw new Error("D1 command failed. Check the database and last operator receipt.");
    }
    return parsed.data.result[0];
  }

  function prepare(sql: string) {
    const make = (params: unknown[]) => ({
      __stmt: { sql, params } as BoundStmt,
      bind: (...next: unknown[]) => make(next),
      all: async () => execSql(sql, params),
      first: async (col?: string) => {
        const res = await execSql(sql, params);
        const row = res.results[0];
        if (!row) return null;
        return col ? row[col] : row;
      },
      run: async () => execSql(sql, params),
    });
    return make([]);
  }

  const DB = {
    prepare,
    async batch(stmts: { __stmt: BoundStmt }[]) {
      const out = [];
      for (const s of stmts) {
        out.push(await execSql(s.__stmt.sql, s.__stmt.params));
      }
      return out;
    },
  } as unknown as Env["DB"];

  function r2Path(key: string) {
    const bucket = required(env, "HQ_R2_BUCKET");
    if (!/^backups\/\d{4}-\d{2}-\d{2}\.json\.gz$/.test(key)) {
      throw new Error("Unexpected backup key. Expected backups/YYYY-MM-DD.json.gz.");
    }
    return `/r2/buckets/${encodeURIComponent(bucket)}/objects/${key}`;
  }

  const VAULT = {
    async head(key: string) {
      const res = await api(r2Path(key), "HEAD");
      return res.status === 404 ? null : { key };
    },
    async get(key: string) {
      const res = await api(r2Path(key), "GET");
      if (res.status === 404) return null;
      const buf = await res.arrayBuffer();
      return { arrayBuffer: async () => buf };
    },
    async put(key: string, value: Uint8Array | ArrayBuffer | string) {
      const bytes =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      const res = await api(r2Path(key), "PUT", bytes, "application/gzip");
      if (!res.ok) throw new Error(`R2 upload failed with HTTP ${res.status}.`);
      return { key, size: bytes.byteLength };
    },
  } as unknown as Env["VAULT"];

  return {
    DB,
    VAULT,
    MAINTENANCE: env.HQ_MAINTENANCE ?? "open",
    KEY: env.HQ_KEY ?? "",
  } as unknown as Env;
}

export async function consoleCommand(input: Record<string, unknown>, env: NodeJS.ProcessEnv) {
  return runOperatorAction(createRestEnv(env), input, { sendNow: false });
}

async function main() {
  if (process.argv.includes("--help") || process.stdin.isTTY) {
    console.log(
      "Pipe one JSON object with an action to pnpm ops. See docs/operations.md for required variables and recovery steps.",
    );
    return;
  }
  let body = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) body += chunk;
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(body);
  } catch {
    throw new Error("Send one UTF-8 JSON command on standard input.");
  }
  if (!input || typeof input.action !== "string") {
    throw new Error("Missing action. See docs/operations.md.");
  }
  console.log(JSON.stringify(await consoleCommand(input, process.env)));
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Operator command failed.");
    process.exitCode = 1;
  });
