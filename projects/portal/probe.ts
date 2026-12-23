import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { compose } from "./src/codec.ts";
import type { Bindings } from "./src/core.ts";
import { drive, files, start } from "./src/drive.ts";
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
const rendered = await github("/markdown", token, {
  method: "POST",
  body: JSON.stringify({ text: body, mode: "gfm", context: env.REPO }),
});
assert.ok(rendered.ok);
const html = await rendered.text();
assert.match(html, /local/);
assert.doesNotMatch(html, /user-mention/);
async function signed() {
  const item = await thread(env, await installation(env), "issues", number);
  const url = item?.bodyHTML.match(
    /https:\/\/private-user-images\.githubusercontent\.com\/[^"<> ]+/,
  )?.[0];
  if (!url) throw Error("Paste a private image on the sandbox issue");
  return url.replaceAll("&amp;", "&");
}
async function status(url: string) {
  const r = await fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "error" });
  await r.body?.cancel();
  return r.status;
}
const first = await signed();
assert.ok([200, 206].includes(await status(first)));
const uri = await start(
  env,
  "portal-probe.bin",
  "application/octet-stream",
  262145,
  env.DRIVE_ROOT,
);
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
await drive(env, `${files}/${result.id}`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ trashed: true }),
});
const email = await fetch(`${env.ORIGIN}/auth/start`, {
  method: "POST",
  headers: { Origin: env.ORIGIN, "Content-Type": "application/json" },
  body: JSON.stringify({ email: env.OWNER }),
});
assert.ok(email.ok);
const terminal = createInterface({ input: process.stdin, output: process.stdout });
try {
  assert.equal(
    await terminal.question(
      "Check the sandbox inbox. Type received if the subject has six digits and the link is present: ",
    ),
    "received",
  );
} finally {
  terminal.close();
}
console.log("Waiting for attachment expiry (up to 20 minutes)");
for (let i = 0; i < 40 && [200, 206].includes(await status(first)); i++) await wait(30000);
assert.ok([401, 403, 404].includes(await status(first)));
assert.ok([200, 206].includes(await status(await signed())));
writeFileSync(
  output,
  JSON.stringify({
    denied,
    html,
    upload: { status: chunk.status, range: chunk.headers.get("range") },
    completion: final.status,
    email: email.status,
    refreshed: true,
  }),
  { mode: 0o600, flag: "wx" },
);
