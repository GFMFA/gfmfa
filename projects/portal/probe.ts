import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { z } from "zod";
import { runtime } from "./runtime.ts";
import { compose } from "./src/codec.ts";
import type { Bindings } from "./src/core.ts";
import { drive, files, locate, start } from "./src/drive.ts";
import { github, installation } from "./src/github.ts";
import { thread } from "./src/upstream.ts";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw Error(`Missing ${name}`);
  return value;
}
const env: Bindings = JSON.parse(readFileSync(required("SANDBOX_CONFIG"), "utf8"));
if (required("CONFIRM_SANDBOX") !== env.REPO) throw Error("Confirm the exact sandbox repository");
const outsider = required("OUTSIDER_TOKEN");
const number = Number(required("ATTACHMENT_ISSUE"));
const output = required("PROBE_OUTPUT");
const token = await installation(env);
const [owner, name] = env.REPO.split("/");
const response = await github("/graphql", outsider, {
  method: "POST",
  body: JSON.stringify({
    query: "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){id}}",
    variables: { owner, name },
  }),
});
const denied = await response.json<{
  data?: { repository: unknown };
  errors?: { type: string }[];
}>();
assert.equal(denied.data?.repository, null);
assert.ok(denied.errors?.some((error) => ["NOT_FOUND", "FORBIDDEN"].includes(error.type)));
const { body } = compose("@[local]", [{ id: "local", name: "local" }]);
const outsiderRepo = await github(`/repos/${env.REPO}`, outsider);
assert.equal(outsiderRepo.status, 404);
const sample = await thread(env, token, "issues", number);
if (
  !sample?.body.includes(body) ||
  !sample.bodyHTML.includes(body) ||
  sample.bodyHTML.includes("user-mention")
)
  throw Error(
    "Include the non-pinging local marker in the dedicated sandbox issue with no other mentions",
  );
const bundle = await build({
  stdin: {
    contents:
      'import {signed} from "./src/attachments.ts";export default {async fetch(r){return Response.json(await signed(await r.text()))}}',
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  conditions: ["workerd"],
  write: false,
});
async function signed(html: string) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      ...runtime,
      host: "127.0.0.1",
      port: 0,
      modules: true,
      script: bundle.outputFiles[0].text,
    }),
  );
  try {
    const response = await mf.dispatchFetch("https://probe.test/", { method: "POST", body: html });
    const links = z.array(z.string()).parse(await response.json());
    if (!links[0]) throw Error("Paste a private image on the sandbox issue");
    return links[0];
  } finally {
    await mf.dispose();
  }
}
async function status(url: string) {
  const r = await fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "error" });
  await r.body?.cancel();
  return r.status;
}
const first = await signed(sample.bodyHTML);
assert.ok([200, 206].includes(await status(first)));
async function scope() {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({
      client_id: env.DRIVE_CLIENT,
      client_secret: env.DRIVE_SECRET,
      refresh_token: env.DRIVE_REFRESH,
      grant_type: "refresh_token",
    }),
  });
  assert.ok(response.ok);
  const { scope } = await response.json<{ scope?: string }>();
  assert.equal(
    scope,
    "https://www.googleapis.com/auth/drive.file",
    "Use a dedicated drive.file grant",
  );
  return scope;
}

async function lookup(portalId: string, id: string, parent: string, kind: "folder" | "asset") {
  for (let n = 0; n < 6; n++) {
    const found = await locate(env, portalId, parent, kind);
    if (found) {
      assert.equal(found, id);
      return true;
    }
    await wait(1000);
  }
  throw Error("Drive did not index the private Portal identifier");
}

async function metadata(id: string, parent: string, expected: boolean) {
  const response = await drive(env, `${files}/${id}?fields=trashed,parents`);
  const { trashed, parents } = await response.json<{ trashed: boolean; parents: string[] }>();
  assert.equal(trashed, expected);
  assert.deepEqual(parents, [parent]);
  return { trashed, parentMatched: true };
}

async function purge(id: string) {
  const url = files + "/" + id;
  const removed = await drive(env, url, { method: "DELETE" });
  const missing = await drive(env, url + "?fields=trashed,parents", {}, undefined, true);
  assert.equal(missing.status, 404);
  return { deleteStatus: removed.status, getStatus: missing.status };
}

async function inspect<T>(id: string, check: () => Promise<T>) {
  let cleanup: Awaited<ReturnType<typeof purge>>;
  let info: T;
  try {
    info = await check();
  } finally {
    cleanup = await purge(id);
  }
  return { ...info, ...cleanup };
}

async function checkDrive() {
  const grant = await scope();
  const key = crypto.randomUUID();
  const response = await drive(env, files, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "portal-probe-" + key,
      mimeType: "application/vnd.google-apps.folder",
      parents: [env.DRIVE_ROOT],
      appProperties: { portalId: key },
    }),
  });
  const folder = await response.json<{ id: string }>();
  assert.ok(folder.id);
  const folderInfo = await inspect(folder.id, async () => ({
    created: response.status,
    lookup: await lookup(key, folder.id, env.DRIVE_ROOT, "folder"),
    ...(await metadata(folder.id, env.DRIVE_ROOT, false)),
    file: await checkAsset(folder.id),
  }));
  const { file, ...details } = folderInfo;
  return { ...file, grant, folder: details };
}

async function checkAsset(parent: string) {
  const key = crypto.randomUUID();
  const uri = await start(env, key, "portal-probe.bin", "application/octet-stream", 262145, parent);
  const chunk = await drive(env, uri, {
    method: "PUT",
    body: new Uint8Array(262144),
    headers: { "Content-Range": "bytes 0-262143/262145" },
  });
  assert.equal(chunk.status, 308);
  assert.equal(chunk.headers.get("range"), "bytes=0-262143");
  const final = await drive(env, uri, {
    method: "PUT",
    body: new Uint8Array(1),
    headers: { "Content-Range": "bytes 262144-262144/262145" },
  });
  assert.ok(final.ok);
  const result = await final.json<{ id: string }>();
  assert.ok(result.id);

  const asset = await inspect(result.id, async () => {
    const matched = await lookup(key, result.id, parent, "asset");
    const active = await metadata(result.id, parent, false);
    await drive(env, `${files}/${result.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    return { lookup: matched, active, trash: await metadata(result.id, parent, true) };
  });
  return {
    upload: { status: chunk.status, range: chunk.headers.get("range") },
    completion: final.status,
    asset,
  };
}
const storage = await checkDrive();
const requestedAt = new Date().toISOString();
const email = await fetch(`${env.ORIGIN}/auth/start`, {
  method: "POST",
  redirect: "error",
  headers: { Origin: env.ORIGIN, "Content-Type": "application/json" },
  body: JSON.stringify({ email: env.OWNER }),
});
assert.ok(email.ok);
const terminal = createInterface({ input: process.stdin, output: process.stdout });
try {
  assert.equal(
    await terminal.question(
      `Check the OWNER inbox for a new message requested at ${requestedAt}. Type received only if this message contains a six-digit subject code and a sign-in link. `,
    ),
    "received",
  );
} finally {
  terminal.close();
}
console.log("Checking attachment expiry for up to 20 minutes");
for (let i = 0; i < 40 && [200, 206].includes(await status(first)); i++) await wait(30000);
assert.ok([401, 403, 404].includes(await status(first)));
const refreshed = await thread(env, await installation(env), "issues", number);
assert.ok(refreshed);
assert.ok([200, 206].includes(await status(await signed(refreshed.bodyHTML))));
writeFileSync(
  output,
  JSON.stringify({
    denied,
    outsiderStatus: outsiderRepo.status,
    issue: {
      ...sample,
      bodyHTML: sample.bodyHTML.replace(/https:\/\/[^"<> ]+/g, "[redacted]"),
      comments: undefined,
    },
    ...storage,
    email: email.status,
    refreshed: true,
  }),
  { mode: 0o600, flag: "wx" },
);
