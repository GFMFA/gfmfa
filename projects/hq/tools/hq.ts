import { unlink } from "node:fs/promises";
import { z } from "zod";
import { snapshots } from "../src/operations/backup.ts";
import { checkCold, saveCold, stageCold } from "./cold.ts";
import { consoleAction, type Query } from "./operator.ts";

function required(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name];
  if (!value) throw new Error(`Set ${name} first.`);
  return value;
}

function credentials(env: NodeJS.ProcessEnv) {
  const account = required(env, "CLOUDFLARE_ACCOUNT_ID");
  const token = required(env, "CLOUDFLARE_API_TOKEN");
  if (!/^[a-f0-9]{32}$/i.test(account)) throw new Error("Check CLOUDFLARE_ACCOUNT_ID.");
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  async function api(path: string, method: string, body?: string) {
    const response = await fetch(base + path, {
      method,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
    if (!response.ok)
      throw new Error(
        `Cloudflare returned HTTP ${response.status}. Check the account and token scope.`,
      );
    return response;
  }
  const query: Query = async (sql, params) => {
    const database = required(env, "HQ_D1_ID");
    const response = await api(
      `/d1/database/${encodeURIComponent(database)}/query`,
      "POST",
      JSON.stringify({ sql, params }),
    );
    const parsed = z
      .object({
        success: z.literal(true),
        result: z
          .array(
            z.object({
              success: z.literal(true),
              results: z.array(z.record(z.string(), z.unknown())),
            }),
          )
          .length(1),
      })
      .safeParse(await response.json());
    if (!parsed.success) {
      throw new Error("D1 command failed. Check the database and last operator receipt.");
    }
    return parsed.data.result[0].results;
  };
  function object(name: string) {
    const bucket = required(env, "HQ_R2_BUCKET");
    if (!/^(snapshots|cold)\/[a-f0-9-]+\/[a-z0-9-]+\.json$/.test(name))
      throw new Error("Unexpected backup path.");
    return `/r2/buckets/${encodeURIComponent(bucket)}/objects/${name}`;
  }
  async function write(name: string, body: string) {
    const response = await api(object(name), "PUT", body);
    const saved = await response.json<{
      success: boolean;
      result?: { key: string; size: string };
    }>();
    if (
      !saved.success ||
      saved.result?.key !== name ||
      Number(saved.result.size) !== Buffer.byteLength(body)
    ) {
      throw new Error("Staging incomplete. Check R2 and start a new isolated import.");
    }
  }
  return { query, write, read: async (name: string) => (await api(object(name), "GET")).text() };
}

function coldKey(env: NodeJS.ProcessEnv) {
  const key = Buffer.from(required(env, "HQ_COLD_KEY"), "base64");
  if (key.length !== 32) throw new Error("Provide a 32-byte archive key encoded as base64.");
  return key;
}

export async function consoleCommand(input: Record<string, unknown>, env: NodeJS.ProcessEnv) {
  const file = String(input.file ?? "");
  if (input.action === "check") return checkCold(file, coldKey(env));
  const { query, read, write } = credentials(env);
  if (input.action === "stage") return stageCold(file, coldKey(env), write);
  if (input.action === "export") {
    const current = async () => (await snapshots(query)).find((entry) => entry.id === input.id);
    const source = await current();
    if (!source)
      throw new Error("Backup unavailable. Select an available snapshot from the catalog.");
    const key = coldKey(env);
    await saveCold(file, key, source, read);
    if (!(await current())) {
      await unlink(file);
      throw new Error("Backup cancelled while exporting. Select a new snapshot.");
    }
    return checkCold(file, key);
  }
  return consoleAction(query, input, env.HQ_MAINTENANCE ?? "open");
}

async function main() {
  if (process.argv.includes("--help") || process.stdin.isTTY) {
    console.log(
      "Pipe one JSON object with an action to pnpm ops. See docs/operations.md for required variables and incident steps.",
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
  if (!input || typeof input.action !== "string")
    throw new Error("Missing action. See docs/operations.md.");
  console.log(JSON.stringify(await consoleCommand(input, process.env)));
}
if (import.meta.main)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Operator command failed.");
    process.exitCode = 1;
  });
