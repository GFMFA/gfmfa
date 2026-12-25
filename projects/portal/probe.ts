import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { prepare } from "./operator.ts";
import { attachments } from "./probe-attachments.ts";
import { boards } from "./src/boards.ts";
import { compose } from "./src/codec.ts";
import { driveFetch, files, locateAsset, startResumableUpload } from "./src/drive.ts";
import { appBotLogin, github, graph, installation, mutate } from "./src/github.ts";
import { taxonomy, templateFiles } from "./src/upstream.ts";

class ProbeFailure extends Error {}

function input<T>(schema: z.ZodType<T>, value: unknown, message: string) {
  const result = schema.safeParse(value);
  if (!result.success) throw new ProbeFailure(message);
  return result.data;
}

const target = z.enum(["github", "drive", "attachments"]);

export function selection(args: string[], vars: NodeJS.ProcessEnv, repo: string) {
  if (!repo || vars.CONFIRM_SANDBOX !== repo) throw new ProbeFailure("Check CONFIRM_SANDBOX");
  const [command, ...names] = args;
  if (command === "deployment" && !names.length) {
    return { targets: ["deployment"] as const, issue: undefined };
  }
  if (command !== "contracts") throw new ProbeFailure("Expected deployment or contracts");
  const targets = [
    ...new Set(
      input(z.array(target).nonempty(), names, "Select targets: github, drive, attachments"),
    ),
  ];
  const issue = targets.includes("attachments")
    ? input(
        z
          .string()
          .regex(/^[1-9]\d*$/)
          .transform(Number)
          .pipe(z.int()),
        vars.ATTACHMENT_ISSUE,
        "Check ATTACHMENT_ISSUE",
      )
    : undefined;
  return { targets, issue };
}

type Sandbox = ReturnType<typeof prepare>["secrets"];

export async function repositoryChecks(env: Sandbox) {
  await appBotLogin({ CLIENT: env.CLIENT, APP_KEY: env.APP_KEY });
  const token = await installation(env);
  const data = await taxonomy(env, token);
  assert.ok(
    data.id &&
      [data.labels, data.issueTypes, data.discussionCategories].every((group) =>
        Array.isArray(group?.nodes),
      ),
  );
  const root = await github(`/repos/${env.REPO}/contents`, token);
  if (!root.ok || !Array.isArray(await root.json())) {
    throw new ProbeFailure(
      "Cannot read repository Contents. Check the initial commit and App permissions",
    );
  }
  const templates = await templateFiles(env, token);
  const projects = await boards(env, token);
  return {
    appBotLogin: true,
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
  if (scope !== "https://www.googleapis.com/auth/drive.file") {
    throw new ProbeFailure("Expected only the drive.file grant");
  }
  return { accessToken: z.string().min(1).parse(access_token) };
}
type Grant = Awaited<ReturnType<typeof grant>>;

async function creation<T>(request: Promise<T>, guidance: string, identifier: string) {
  try {
    return await request;
  } catch {
    console.error(guidance, identifier);
    throw new ProbeFailure("Creation outcome unknown. Check the sandbox before retrying");
  }
}

async function findAsset(auth: Grant, portalId: string, rootFolderId: string) {
  for (let n = 0; n < 6; n++) {
    const found = await locateAsset(auth, portalId, rootFolderId);
    if (found) return found;
    await wait(1000);
  }
  throw new ProbeFailure("Drive did not index the private Portal identifier");
}

async function objectId(auth: Grant, response: Response, portalId: string, rootFolderId: string) {
  try {
    return z.object({ id: z.string().regex(/^[\w-]+$/) }).parse(await response.json()).id;
  } catch {
    try {
      const recovered = await findAsset(auth, portalId, rootFolderId);
      await remove(auth, recovered, true);
    } catch {
      console.error("Inspect and remove Drive object with portalId", portalId);
      throw new ProbeFailure("Drive cleanup unconfirmed");
    }
    throw new ProbeFailure("Missing Drive ID");
  }
}

async function metadata(auth: Grant, id: string, parent: string) {
  const response = await driveFetch(auth, `${files}/${id}?fields=trashed,parents`);
  assert.ok(response.ok);
  const { trashed, parents } = await response.json<{ trashed: boolean; parents: string[] }>();
  assert.equal(trashed, false);
  assert.deepEqual(parents, [parent]);
  return { trashed: false as const, parentMatched: true as const };
}

async function remove(auth: Grant, id: string, verify = false) {
  try {
    const url = `${files}/${id}`;
    const removed = await driveFetch(auth, url, { method: "DELETE" });
    if (verify) {
      const missing = await driveFetch(auth, `${url}?fields=id`, {}, true);
      assert.equal(missing.status, 404);
    }
    return removed.status;
  } catch {
    console.error("Check and remove temporary Drive object", id);
    throw new ProbeFailure("Drive cleanup unconfirmed");
  }
}

export async function deployment(env: Sandbox, ask: (prompt: string) => Promise<string>) {
  const repository = await repositoryChecks(env);
  const auth = await grant(env);
  const portalId = crypto.randomUUID();
  const uri = await creation(
    startResumableUpload(
      auth,
      portalId,
      `portal-probe-${portalId}.bin`,
      "application/octet-stream",
      1,
      env.DRIVE_ROOT,
    ),
    "Inspect Drive for portalId",
    portalId,
  );
  const uploaded = await creation(
    driveFetch(auth, uri, {
      method: "PUT",
      body: new Uint8Array(1),
      headers: { "Content-Range": "bytes 0-0/1" },
    }),
    "Inspect Drive for portalId",
    portalId,
  );
  const id = await objectId(auth, uploaded, portalId, env.DRIVE_ROOT);
  try {
    await metadata(auth, id, env.DRIVE_ROOT);
  } finally {
    await remove(auth, id);
  }
  const home = await fetch(env.ORIGIN, { redirect: "error" });
  if (!home.ok) throw new ProbeFailure("ORIGIN is unreachable");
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
  if (!email.ok) throw new ProbeFailure("OWNER sign-in request failed");

  const answer = await ask(
    `Check OWNER for a new message matching ${requestedAt} with a six-digit subject code and a link to ORIGIN. Type received to confirm: `,
  );
  if (answer !== "received") throw new ProbeFailure("Delivery not confirmed");
  return {
    ...repository,
    driveFileOnly: true,
    driveRoundTrip: true,
    origin: home.status,
    email: email.status,
    inbox: true,
  };
}

async function deleteIssue(token: string, id: string) {
  const clientMutationId = crypto.randomUUID();
  const response = await github("/graphql", token, {
    method: "POST",
    body: JSON.stringify({
      query: "mutation($input:DeleteIssueInput!){deleteIssue(input:$input){clientMutationId}}",
      variables: { input: { issueId: id, clientMutationId } },
    }),
  });
  if (response.status === 403) {
    if (
      response.headers.get("x-ratelimit-remaining") === "0" ||
      response.headers.has("retry-after")
    ) {
      return "failed";
    }
    const body = await response.text();
    if (/rate[ _-]?limit|abuse detection|too many requests/i.test(body)) return "failed";
    return "forbidden";
  }
  if (!response.ok) return "failed";
  const { errors, data } = await response.json<{
    errors?: { type?: string; extensions?: { code?: string } }[];
    data?: { deleteIssue?: { clientMutationId: string } };
  }>();
  if (errors?.length) {
    return !data?.deleteIssue && errors.every((e) => (e.type ?? e.extensions?.code) === "FORBIDDEN")
      ? "forbidden"
      : "failed";
  }
  return data?.deleteIssue?.clientMutationId === clientMutationId ? "deleted" : "failed";
}

async function cleanupIssue(token: string, id: string, number: number) {
  const result = await deleteIssue(token, id).catch(() => "failed");
  if (result === "deleted") return false;
  try {
    const { issue } = await mutate<{ issue: { id: string; state: string } }>(
      token,
      "updateIssue",
      { id, state: "CLOSED" },
      "issue{id state}",
    );
    assert.ok(issue.id === id && issue.state === "CLOSED");
    console.error("Closed temporary issue #" + number);
  } catch {
    console.error("Check and close temporary issue #" + number);
    throw new ProbeFailure("Issue cleanup unconfirmed");
  }
  if (result !== "forbidden") {
    throw new ProbeFailure("Issue deletion failed despite successful closure");
  }
  return true;
}

export async function githubContract(env: Sandbox) {
  const token = await installation(env);
  const base = "/repos/" + env.REPO;
  const { body } = compose("@[local]", [{ id: "local", name: "local", login: "octocat" }]);
  assert.equal(body, "＠local");
  const title = "portal-probe-" + crypto.randomUUID();
  const created = await creation(
    github(base + "/issues", token, {
      method: "POST",
      body: JSON.stringify({ title, body }),
    }),
    "Find and close temporary issue",
    title,
  );
  if (!created.ok) {
    console.error("Check for temporary issue", title);
    throw new ProbeFailure("Issue creation failed");
  }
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
      throw new ProbeFailure("Issue cleanup unconfirmed");
    }
    throw new ProbeFailure("Missing issue identity");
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
  return { marker: true, mentionFree: true, closed };
}

export async function driveContract(env: Sandbox) {
  const auth = await grant(env);
  const portalId = crypto.randomUUID();
  const upload = <T>(request: Promise<T>) =>
    creation(request, "Inspect Drive for portalId", portalId);
  const uri = await upload(
    startResumableUpload(
      auth,
      portalId,
      "portal-probe.bin",
      "application/octet-stream",
      262145,
      env.DRIVE_ROOT,
    ),
  );
  const chunk = await upload(
    driveFetch(auth, uri, {
      method: "PUT",
      body: new Uint8Array(262144),
      headers: { "Content-Range": "bytes 0-262143/262145" },
    }),
  );
  if (chunk.ok) {
    const early = await objectId(auth, chunk, portalId, env.DRIVE_ROOT);
    await remove(auth, early, true);
    throw new ProbeFailure("Unexpected upload completion");
  }
  assert.equal(chunk.status, 308);
  assert.equal(chunk.headers.get("range"), "bytes=0-262143");
  const final = await upload(
    driveFetch(auth, uri, {
      method: "PUT",
      body: new Uint8Array(1),
      headers: { "Content-Range": "bytes 262144-262144/262145" },
    }),
  );
  assert.ok(final.ok);

  const id = await objectId(auth, final, portalId, env.DRIVE_ROOT);
  let details: { lookup: true; parentMatched: true; trashed: false };
  let deleteStatus: number;
  try {
    assert.equal(await findAsset(auth, portalId, env.DRIVE_ROOT), id);
    const meta = await metadata(auth, id, env.DRIVE_ROOT);
    details = { lookup: true, parentMatched: meta.parentMatched, trashed: meta.trashed };
  } finally {
    deleteStatus = await remove(auth, id, true);
  }
  return {
    upload: { status: chunk.status, range: chunk.headers.get("range"), completion: final.status },
    asset: { ...details, deleteStatus, getStatus: 404 },
  };
}

const success = z.int().min(200).max(299);
const yes = z.literal(true);
const readable = z.literal([200, 206]);
const evidence = z
  .object({
    deployment: z.object({
      appBotLogin: yes,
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
      closed: z.boolean(),
    }),
    drive: z.object({
      upload: z.object({
        status: z.literal(308),
        range: z.literal("bytes=0-262143"),
        completion: success,
      }),
      asset: z.object({
        lookup: yes,
        parentMatched: yes,
        trashed: z.literal(false),
        deleteStatus: success,
        getStatus: z.literal(404),
      }),
    }),
    attachments: z.object({
      initial: readable,
      expired: z.literal([401, 403, 404]),
      refreshed: readable,
    }),
  })
  .partial();

export function save(path: string | undefined, result: unknown) {
  if (path) {
    writeFileSync(path, JSON.stringify(evidence.parse(result)), { mode: 0o600, flag: "wx" });
  }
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

function configuration(vars: NodeJS.ProcessEnv) {
  const raw = readFileSync(vars.SANDBOX_CONFIG ?? "", "utf8");
  const { LOCALE, MAX_BYTES, ...core } = z.record(z.string(), z.string()).parse(JSON.parse(raw));
  assert.ok(LOCALE && MAX_BYTES);
  const { secrets } = prepare(JSON.stringify(core), JSON.stringify({ LOCALE, MAX_BYTES }));
  return secrets;
}

export async function run(args: string[], vars: NodeJS.ProcessEnv) {
  let secrets: Sandbox;
  try {
    secrets = configuration(vars);
  } catch {
    throw new ProbeFailure("Check the merged SANDBOX_CONFIG file");
  }
  const { targets, issue } = selection(args, vars, secrets.REPO);
  if (vars.PROBE_OUTPUT && existsSync(vars.PROBE_OUTPUT)) {
    throw new ProbeFailure("PROBE_OUTPUT already exists");
  }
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
        results.github = await githubContract(secrets);
        break;
      case "attachments":
        assert.ok(issue);
        results.attachments = await attachments(secrets, issue);
        break;
    }
  }
  try {
    save(vars.PROBE_OUTPUT, results);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new ProbeFailure("PROBE_OUTPUT already exists");
    }
    throw new ProbeFailure("Cannot save evidence to PROBE_OUTPUT");
  }
}

const attachmentDiagnostics = new Set([
  "Attachment expiry timeout",
  "Paste a private image on the sandbox issue",
]);

export async function cli(args: string[], vars: NodeJS.ProcessEnv) {
  try {
    await run(args, vars);
    console.log("Verification passed");
    return 0;
  } catch (error) {
    const reason =
      error instanceof ProbeFailure ||
      (error instanceof Error && attachmentDiagnostics.has(error.message))
        ? error.message
        : "Provider check failed. Check GitHub, Drive or Portal connectivity and permissions.";
    console.error(reason);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await cli(process.argv.slice(2), process.env);
