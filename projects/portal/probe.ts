import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { prepare } from "./operator.ts";
import { attachments } from "./probe-attachments.ts";
import { boards } from "./src/boards.ts";
import { compose } from "./src/codec.ts";
import { drive, files, folderMime, locate, start } from "./src/drive.ts";
import { github, graph, installation, MutationRejected, mutate } from "./src/github.ts";
import { taxonomy, templateFiles } from "./src/upstream.ts";

const target = z.enum(["github", "drive", "attachments"]);
export function selection(args: string[], vars: NodeJS.ProcessEnv, repo: string) {
  if (!repo || vars.CONFIRM_SANDBOX !== repo) throw Error("Check CONFIRM_SANDBOX");
  const [command, ...names] = args;
  if (command === "deployment" && !names.length)
    return { targets: ["deployment"] as const, login: undefined, issue: undefined };
  if (command !== "contracts") throw Error("Expected deployment or contracts");
  const targets = [...new Set(z.array(target).nonempty().parse(names))];
  const issue = targets.includes("attachments")
    ? z
        .string()
        .regex(/^[1-9]\d*$/)
        .transform(Number)
        .pipe(z.int())
        .parse(vars.ATTACHMENT_ISSUE)
    : undefined;
  const login = targets.includes("github")
    ? z
        .string()
        .regex(/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i)
        .parse(vars.PROBE_LOGIN ?? "octocat")
    : undefined;
  return { targets, issue, login };
}

type Sandbox = ReturnType<typeof prepare>["secrets"];
export async function repositoryChecks(env: Sandbox) {
  const token = await installation(env);
  const data = await taxonomy(env, token);
  assert.ok(
    data.id &&
      [data.labels, data.issueTypes, data.discussionCategories].every((group) =>
        Array.isArray(group?.nodes),
      ),
  );
  const root = await github(`/repos/${env.REPO}/contents`, token);
  assert.ok(root.ok && Array.isArray(await root.json()));
  const templates = await templateFiles(env, token);
  const projects = await boards(env, token);
  return {
    taxonomy: true,
    contents: true,
    templates: templates !== null,
    statusBoard: projects.some((p) => !!p.field.id),
  };
}

async function grant(env: Sandbox) {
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

  const { scope, access_token } = await response.json<{ scope: string; access_token: string }>();
  assert.equal(scope, "https://www.googleapis.com/auth/drive.file");
  return { accessToken: z.string().min(1).parse(access_token) };
}
type Grant = Awaited<ReturnType<typeof grant>>;
async function folder(auth: Grant, parent: string, key: string) {
  const response = await drive(auth, files, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "portal-probe-" + key,
      mimeType: folderMime,
      parents: [parent],
      appProperties: { portalId: key },
    }),
  });
  return objectId(auth, response, key, parent, "folder");
}
async function objectId(
  auth: Grant,
  response: Response,
  key: string,
  parent: string,
  kind: "folder" | "asset",
) {
  try {
    return z.object({ id: z.string().regex(/^[\w-]+$/) }).parse(await response.json()).id;
  } catch {
    try {
      const recovered = await find(auth, key, parent, kind);
      await remove(auth, recovered, true);
    } catch {
      console.error("Inspect and remove Drive object with portalId", key);
      throw Error("Drive cleanup unconfirmed");
    }
    throw Error("Missing Drive ID");
  }
}
async function metadata(auth: Grant, id: string, parent: string, expected: boolean) {
  const response = await drive(auth, files + "/" + id + "?fields=trashed,parents");
  assert.ok(response.ok);
  const { trashed, parents } = await response.json<{ trashed: boolean; parents: string[] }>();
  assert.equal(trashed, expected);
  assert.deepEqual(parents, [parent]);
  return { trashed: expected, parentMatched: true };
}
async function remove(auth: Grant, id: string, verify = false) {
  try {
    const url = files + "/" + id;
    const removed = await drive(auth, url, { method: "DELETE" });
    if (verify) {
      const missing = await drive(auth, url + "?fields=id", {}, undefined, true);
      assert.equal(missing.status, 404);
    }
    return removed.status;
  } catch {
    console.error("Check and remove temporary Drive object", id);
    throw Error("Drive cleanup unconfirmed");
  }
}
export async function deployment(env: Sandbox, ask: (prompt: string) => Promise<string>) {
  const repository = await repositoryChecks(env);
  const auth = await grant(env);
  const id = await folder(auth, env.DRIVE_ROOT, crypto.randomUUID());
  try {
    await metadata(auth, id, env.DRIVE_ROOT, false);
  } finally {
    await remove(auth, id);
  }
  const home = await fetch(env.ORIGIN, { redirect: "error" });
  assert.ok(home.ok);
  await home.body?.cancel();
  console.error(
    "Allow 60 seconds between OWNER sign-in requests. A cooldown response does not prove delivery.",
  );
  const requestedAt = new Date().toISOString();
  const email = await fetch(`${env.ORIGIN}/auth/start`, {
    method: "POST",
    redirect: "error",
    headers: { Origin: env.ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ email: env.OWNER }),
  });
  assert.ok(email.ok);

  const answer = await ask(
    `Check OWNER for a new message matching ${requestedAt} with a six-digit subject code and a link to ORIGIN. Type received to confirm: `,
  );
  if (answer !== "received") throw Error("Delivery not confirmed");
  return {
    ...repository,
    driveFileOnly: true,
    driveRoundTrip: true,
    origin: home.status,
    email: email.status,
    inbox: true,
  };
}

async function cleanupIssue(token: string, id: string, number: number) {
  try {
    const clientMutationId = crypto.randomUUID();
    try {
      const deleted = await mutate<{ clientMutationId: string }>(token, "deleteIssue", {
        issueId: id,
        clientMutationId,
      });
      assert.equal(deleted.clientMutationId, clientMutationId);
      return false;
    } catch (error) {
      if (!(error instanceof MutationRejected)) throw error;
    }
    const { issue } = await mutate<{ issue: { id: string; state: string } }>(
      token,
      "updateIssue",
      { id, state: "CLOSED" },
      "issue{id state}",
    );
    assert.ok(issue.id === id && issue.state === "CLOSED");
    console.error("Closed temporary issue #" + number);
    return true;
  } catch {
    console.error("Check and close temporary issue #" + number);
    throw Error("Issue cleanup unconfirmed");
  }
}

export async function githubContract(env: Sandbox, login: string) {
  const token = await installation(env);
  const account = await github("/users/" + login, token);
  assert.ok(account.ok);
  const user = z
    .object({ login: z.string(), node_id: z.string().min(1) })
    .parse(await account.json());
  assert.equal(user.login.toLowerCase(), login.toLowerCase());
  const base = "/repos/" + env.REPO;
  const response = await github(base + "/collaborators/" + login + "/permission", token);
  assert.equal(response.status, 200);
  const { permission } = z
    .object({
      permission: z.literal("none"),
      user: z.object({ node_id: z.literal(user.node_id), login: z.literal(user.login) }),
    })
    .parse(await response.json());
  const { body } = compose("@[local]", [{ id: "local", name: "local" }]);
  assert.equal(body, "＠local");
  const title = "portal-probe-" + crypto.randomUUID();
  const created = await github(base + "/issues", token, {
    method: "POST",
    body: JSON.stringify({ title, body }),
  });
  assert.ok(created.ok);
  const identity = z.object({ node_id: z.string().min(1), number: z.int().positive() });
  const raw = await created.json<{ number?: number; node_id?: string }>().catch(() => null);
  const issue = identity.safeParse(raw);
  if (!issue.success) {
    try {
      const location = created.headers.get("location");
      const prefix = `https://api.github.com${base}/issues/`;
      const number =
        raw?.number ??
        (location?.startsWith(prefix) ? Number(location.slice(prefix.length)) : undefined);
      if (z.int().positive().safeParse(number).success) {
        const result = await github(`${base}/issues/${number}`, token);
        assert.ok(result.ok);
        const recovered = identity.extend({ title: z.literal(title) }).parse(await result.json());
        assert.equal(recovered.number, number);
        await cleanupIssue(token, recovered.node_id, recovered.number);
      } else {
        const id = z.string().min(1).parse(raw?.node_id);
        const { node } = await graph<{ node: { number: number } }>(
          token,
          "query($id:ID!){node(id:$id){... on Issue{number}}}",
          { id },
        );
        await cleanupIssue(token, id, z.int().positive().parse(node.number));
      }
    } catch {
      console.error("Find and close temporary issue", title);
      throw Error("Issue cleanup unconfirmed");
    }
    throw Error("Missing issue identity");
  }
  const { node_id: id, number } = issue.data;
  let closed: boolean;
  try {
    assert.equal(created.status, 201);
    const { node } = await graph<{ node: { bodyHTML: string } }>(
      token,
      "query($id:ID!){node(id:$id){... on Issue{bodyHTML}}}",
      { id },
    );
    assert.ok(node.bodyHTML.includes(body) && !node.bodyHTML.includes("user-mention"));
  } finally {
    closed = await cleanupIssue(token, id, number);
  }
  return { marker: true, mentionFree: true, permissionStatus: response.status, permission, closed };
}

async function find(env: Grant, portalId: string, parent: string, kind: "folder" | "asset") {
  for (let n = 0; n < 6; n++) {
    const found = await locate(env, portalId, parent, kind);
    if (found) return found;
    await wait(1000);
  }
  throw Error("Drive did not index the private Portal identifier");
}

async function lookup(
  auth: Grant,
  key: string,
  id: string,
  parent: string,
  kind: "asset" | "folder",
) {
  assert.equal(await find(auth, key, parent, kind), id);
  return true;
}
async function inspect<T>(auth: Grant, id: string, check: () => Promise<T>) {
  let deleteStatus: number;
  let details: T;
  try {
    details = await check();
  } finally {
    deleteStatus = await remove(auth, id, true);
  }
  return { ...details, deleteStatus, getStatus: 404 };
}
export async function driveContract(env: Sandbox) {
  const auth = await grant(env);
  const key = crypto.randomUUID();
  const id = await folder(auth, env.DRIVE_ROOT, key);
  const { file, ...details } = await inspect(auth, id, async () => ({
    lookup: await lookup(auth, key, id, env.DRIVE_ROOT, "folder"),
    ...(await metadata(auth, id, env.DRIVE_ROOT, false)),
    file: await checkAsset(auth, id),
  }));
  return { ...file, folder: details };
}
async function checkAsset(env: Grant, parent: string) {
  const key = crypto.randomUUID();
  const uri = await start(env, key, "portal-probe.bin", "application/octet-stream", 262145, parent);
  const chunk = await drive(env, uri, {
    method: "PUT",
    body: new Uint8Array(262144),
    headers: { "Content-Range": "bytes 0-262143/262145" },
  });
  if (chunk.ok) {
    const early = await objectId(env, chunk, key, parent, "asset");
    await remove(env, early, true);
    throw Error("Unexpected upload completion");
  }
  assert.equal(chunk.status, 308);
  assert.equal(chunk.headers.get("range"), "bytes=0-262143");
  const final = await drive(env, uri, {
    method: "PUT",
    body: new Uint8Array(1),
    headers: { "Content-Range": "bytes 262144-262144/262145" },
  });
  assert.ok(final.ok);

  const id = await objectId(env, final, key, parent, "asset");
  const asset = await inspect(env, id, async () => {
    const matched = await lookup(env, key, id, parent, "asset");
    const active = await metadata(env, id, parent, false);
    await drive(env, `${files}/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    return { lookup: matched, active, trash: await metadata(env, id, parent, true) };
  });
  return {
    upload: { status: chunk.status, range: chunk.headers.get("range"), completion: final.status },
    asset,
  };
}

const success = z.int().min(200).max(299);
const yes = z.literal(true);
const placement = z.object({ parentMatched: yes, trashed: z.boolean() });
const lifecycle = z.object({ lookup: yes, deleteStatus: success, getStatus: z.literal(404) });
const readable = z.literal([200, 206]);
const evidence = z
  .object({
    deployment: z.object({
      taxonomy: yes,
      contents: yes,
      templates: z.boolean(),
      statusBoard: z.boolean(),
      driveFileOnly: yes,
      driveRoundTrip: yes,
      origin: success,
      email: success,
      inbox: yes,
    }),
    github: z.object({
      marker: yes,
      mentionFree: yes,
      permissionStatus: z.literal(200),
      permission: z.literal("none"),
      closed: z.boolean(),
    }),
    drive: z.object({
      upload: z.object({
        status: z.literal(308),
        range: z.literal("bytes=0-262143"),
        completion: success,
      }),
      folder: lifecycle.extend(placement.shape),
      asset: lifecycle.extend({ active: placement, trash: placement }),
    }),
    attachments: z.object({
      initial: readable,
      expired: z.literal([401, 403, 404]),
      refreshed: readable,
    }),
  })
  .partial();
export function save(path: string | undefined, result: unknown) {
  if (path)
    writeFileSync(path, JSON.stringify(evidence.parse(result)), { mode: 0o600, flag: "wx" });
}

async function confirmInbox(prompt: string) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(prompt);
    for await (const line of terminal) return line;
    return "";
  } finally {
    terminal.close();
  }
}

export async function run(args: string[], vars: NodeJS.ProcessEnv) {
  const raw = readFileSync(vars.SANDBOX_CONFIG ?? "", "utf8");
  const { LOCALE, GRACE, MAX_BYTES, ...core } = z
    .record(z.string(), z.string())
    .parse(JSON.parse(raw));
  assert.ok(LOCALE && GRACE && MAX_BYTES);
  const { secrets } = prepare(JSON.stringify(core), JSON.stringify({ LOCALE, GRACE, MAX_BYTES }));
  const { targets, login, issue } = selection(args, vars, secrets.REPO);
  const results: Record<string, unknown> = {};
  for (const name of targets) {
    console.log("Checking", name);
    switch (name) {
      case "deployment":
        results.deployment = await deployment(secrets, confirmInbox);
        break;
      case "drive":
        results.drive = await driveContract(secrets);
        break;
      case "github":
        assert.ok(login);
        results.github = await githubContract(secrets, login);
        break;
      case "attachments":
        assert.ok(issue);
        results.attachments = await attachments(secrets, issue);
        break;
    }
  }
  save(vars.PROBE_OUTPUT, results);
}
if (import.meta.main) {
  try {
    await run(process.argv.slice(2), process.env);
    console.log("Verification passed");
  } catch {
    console.error(
      "Verification failed. Check sandbox inputs, the last check and the optional output path.",
    );
    process.exitCode = 1;
  }
}
