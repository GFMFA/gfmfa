import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as probe from "../probe.ts";
import { attachments } from "../probe-attachments.ts";
import { driveFake } from "./drive-fake.ts";

const { selection } = probe;

const repo = "private/sandbox";
const env = { CONFIRM_SANDBOX: repo };

test("both commands require exact confirmation and validate all selected targets up front", () => {
  for (const args of [["deployment"], ["contracts", "drive"]]) {
    for (const confirm of [undefined, repo.toUpperCase()]) {
      assert.throws(() => selection(args, { CONFIRM_SANDBOX: confirm }, repo), /CONFIRM_SANDBOX/);
    }
  }
  for (const args of [
    [],
    ["deployment", "drive"],
    ["contracts"],
    ["contracts", "other"],
    ["contracts", "github", "attachments"],
  ]) {
    assert.throws(() => selection(args, env, repo));
  }
  for (const issue of ["0", "1e2", "-2", "9007199254740992"]) {
    assert.throws(() =>
      selection(["contracts", "attachments"], { ...env, ATTACHMENT_ISSUE: issue }, repo),
    );
  }
  for (const target of ["github", "drive"]) {
    assert.deepEqual(selection(["contracts", target], env, repo).targets, [target]);
  }
  assert.deepEqual(selection(["deployment"], env, repo).targets, ["deployment"]);
  assert.deepEqual(
    selection(
      ["contracts", "drive", "github", "attachments"],
      { ...env, ATTACHMENT_ISSUE: "42" },
      repo,
    ).targets,
    ["drive", "github", "attachments"],
  );
});

const sandbox = {
  REPO: repo,
  CLIENT: "app",
  INSTALLATION: "1",
  APP_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ format: "pem", type: "pkcs8" })
    .toString(),
  KEY: "x".repeat(32),
  WEBHOOK: "y".repeat(32),
  CLIENT_SECRET: "secret",
  OWNER: "owner@example.org",
  ORIGIN: "https://private.example.org",
  FROM: "app@mail.example.org",
  SENDER: "Portal",
  DRIVE_ROOT: "root",
  DRIVE_CLIENT: "client",
  DRIVE_SECRET: "secret",
  DRIVE_REFRESH: "refresh",
  LOCALE: "{}",
  MAX_BYTES: "1000000",
};
const json = (value: unknown, status = 200) => Response.json(value, { status });

const appUrl = "https://api.github.com/app";

function githubRead(url: string, init?: RequestInit) {
  if (url === appUrl) {
    assert.equal(init?.method ?? "GET", "GET");
    return json({ slug: "portal-app" });
  }
  if (url.endsWith("/access_tokens")) return json({ token: "ghs_app" }, 201);
  const { query } = JSON.parse(String(init?.body));
  if (query.includes("projectsV2")) {
    return json({
      data: { organization: { projectsV2: { nodes: [], pageInfo: { hasNextPage: false } } } },
    });
  }
  if (query.includes("issueTypes")) {
    return json({
      data: {
        repository: {
          id: "R",
          issueTypes: { nodes: [] },
          labels: { nodes: [] },
          discussionCategories: { nodes: [] },
        },
      },
    });
  }
  throw Error("Unexpected request");
}

test("only readable repository Contents allow an absent template directory", async (t) => {
  let root = 403;
  let directory = 404;
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/contents")) return json([], root);
    if (url.endsWith("/ISSUE_TEMPLATE")) {
      attempts++;
      return json({}, directory);
    }
    return githubRead(url, init);
  });
  for (root of [401, 403, 404, 500]) await assert.rejects(probe.repositoryChecks(sandbox));
  assert.equal(attempts, 0);
  root = 200;
  assert.deepEqual(await probe.repositoryChecks(sandbox), {
    appBotLogin: true,
    taxonomy: true,
    contents: true,
    templates: false,
    statusBoard: false,
  });
  directory = 403;
  await assert.rejects(probe.repositoryChecks(sandbox));
});

test("deployment stops before Drive and email when GitHub App identity fails", async (t) => {
  const requests: string[] = [];
  let app: Response;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    requests.push(url);
    if (url === appUrl) return app;
    if (url.endsWith("/contents")) return json([]);
    if (url.endsWith("/ISSUE_TEMPLATE")) return json({}, 404);
    return githubRead(url, init);
  });
  for (app of [json({ slug: "portal-app" }, 401), json({}), json({ slug: "" })]) {
    requests.length = 0;
    await assert.rejects(
      probe.deployment(sandbox, async () => "received"),
      { status: 502 },
    );
    assert.ok(requests.includes(appUrl));
    assert.ok(requests.every((url) => url.startsWith("https://api.github.com/")));
  }
});

test("deployment verifies flat Drive round-trip, deletes even on read failure and requires inbox confirmation", async (t) => {
  let scope = "https://www.googleapis.com/auth/drive.file";
  let parent = "wrong";
  let deleted = 0;
  let email = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/contents")) return json([]);
    if (url.endsWith("/ISSUE_TEMPLATE")) return json({}, 404);
    if (url.includes("oauth2")) return json({ scope, access_token: "checked" });
    if (url.includes("/upload/drive/")) {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer checked");
      if (init?.method === "POST") {
        assert.deepEqual(JSON.parse(String(init.body)).parents, ["root"]);
        return new Response(null, {
          headers: { location: "https://www.googleapis.com/upload/drive/v3/files?upload_id=probe" },
        });
      }
      return json({ id: "probe-asset" });
    }
    if (url.includes("/drive/")) {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer checked");
      if (init?.method === "DELETE") {
        deleted++;
        return new Response(null, { status: 204 });
      }
      return json({ parents: [parent], trashed: false });
    }
    if (url === sandbox.ORIGIN) return json({});
    if (url === sandbox.ORIGIN + "/auth/start") {
      email++;
      assert.deepEqual(JSON.parse(String(init?.body)), { email: sandbox.OWNER });
      return json({});
    }
    return githubRead(url, init);
  });
  const verify = (answer: string) =>
    probe.deployment(sandbox, async (prompt) => {
      assert.match(prompt, /\d{4}-\d\d-\d\dT.*six-digit.*subject.*ORIGIN/);
      return answer;
    });
  await assert.rejects(verify("received"));
  assert.equal(deleted, 1);
  parent = "root";
  scope += " extra";
  await assert.rejects(verify("received"));
  assert.equal(deleted, 1);
  assert.equal(email, 0);
  scope = scope.split(" ")[0];
  await assert.rejects(verify("no"));
  const result = await verify("received");
  assert.equal(result.inbox, true);
  assert.equal(result.appBotLogin, true);
  assert.equal(email, 2);
});

test("GitHub contract checks non-pinging mention rendering and cleans up even after bad rendering", async (t) => {
  let html = "<p>＠local</p>";
  let reject = true;
  let closed = true;
  let partial = false;
  let title = "";
  const actions: string[] = [];
  const logs: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args.join(" ")));
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access_tokens")) return json({ token: "ghs_app" });
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer ghs_app");
    if (url.endsWith("/issues/98765")) return json({ node_id: "I", number: 98765, title });
    const data = JSON.parse(String(init?.body));
    if (url.endsWith("/issues")) {
      assert.equal(data.body, "＠local");
      actions.push("create");
      title = data.title;
      if (partial) return json({ number: 98765 }, 201);
      return json({ node_id: "I", number: 98765, title: "private" }, 201);
    }
    if (data.query.includes("deleteIssue")) {
      actions.push("delete");
      return reject
        ? json({
            data: { deleteIssue: null },
            errors: [{ type: "FORBIDDEN", path: ["deleteIssue"] }],
          })
        : json({
            data: { deleteIssue: { clientMutationId: data.variables.input.clientMutationId } },
          });
    }
    if (data.query.includes("updateIssue")) {
      assert.equal(data.variables.input.state, "CLOSED");
      actions.push("close");
      return json({
        data: { updateIssue: { issue: { id: "I", state: closed ? "CLOSED" : "OPEN" } } },
      });
    }
    return json({ data: { node: { bodyHTML: html } } });
  });
  const check = () => probe.githubContract(sandbox);
  assert.deepEqual(await check(), {
    marker: true,
    mentionFree: true,
    closed: true,
  });
  assert.match(logs.join(" "), /98765/);
  html = '<a class="user-mention">＠local</a>';
  await assert.rejects(check());
  closed = false;
  await assert.rejects(check(), /cleanup/);
  reject = false;
  await assert.rejects(check());
  assert.deepEqual(actions, [
    "create",
    "delete",
    "close",
    "create",
    "delete",
    "close",
    "create",
    "delete",
    "close",
    "create",
    "delete",
  ]);
  partial = true;
  actions.length = 0;
  await assert.rejects(check());
  assert.deepEqual(actions, ["create", "delete"]);
});

function mockDrive(
  t: import("node:test").TestContext,
  intercept?: (
    url: string,
    init: RequestInit,
    fake: ReturnType<typeof driveFake>,
  ) => Promise<Response>,
) {
  const fake = driveFake(() => {});
  const requests = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.includes("oauth2")) {
      return json({ access_token: "drive", scope: "https://www.googleapis.com/auth/drive.file" });
    }
    return intercept ? intercept(url, init, fake) : fake.fetch(url, init);
  });
  return { fake, requests };
}

test("Drive contract verifies flat chunked upload, portalId lookup and DELETE -> 404 under DRIVE_ROOT", async (t) => {
  let fail = false;
  const logs: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args.join(" ")));
  const { fake } = mockDrive(t, async (url, init, fake) => {
    if (fail && init.method === "DELETE") throw Error("private-secret");
    return fake.fetch(url, init);
  });
  const result = await probe.driveContract(sandbox);
  assert.equal(fake.files.size, 0);
  assert.equal(fake.lookups.length, 1);
  assert.deepEqual(result, {
    upload: { status: 308, range: "bytes=0-262143", completion: 200 },
    asset: {
      lookup: true,
      parentMatched: true,
      trashed: false,
      deleteStatus: 204,
      getStatus: 404,
    },
  });
  fail = true;
  await assert.rejects(probe.driveContract(sandbox), /cleanup/);
  assert.ok(logs.join(" ").includes([...fake.files.keys()][0]));
  assert.doesNotMatch(logs.join(" "), /private-secret/);
});

test("attachment reads require one stable path, expiry within twenty minutes and fresh access", async (t) => {
  const link = "https://private-user-images.githubusercontent.com/path";
  let urls = [link + "?old"];
  let refreshed = link + "?new";
  let expires = true;
  let time = 0;
  let reads = 0;
  const clock = {
    now: () => time,
    wait: async (ms: number) => {
      time += ms;
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/access_tokens")) return json({ token: "ghs_app" });
    if (url.endsWith("/graphql")) {
      const { query, variables } = JSON.parse(String(init.body));
      assert.equal(variables.number, 42);
      assert.doesNotMatch(query, /mutation/);
      const bodyHTML = (reads === 0 ? urls : [refreshed])
        .map((src) => `<img src="${src}">`)
        .join("");
      return json({ data: { repository: { issue: { bodyHTML } } } });
    }
    assert.equal(new Headers(init.headers).get("range"), "bytes=0-0");
    reads++;
    return new Response(null, {
      status: url === refreshed ? 200 : reads > 1 && expires ? 403 : 206,
    });
  });
  const check = () => {
    reads = 0;
    return attachments(sandbox, 42, clock);
  };
  assert.deepEqual(await check(), { initial: 206, expired: 403, refreshed: 200 });
  refreshed = link + "2?new";
  await assert.rejects(check());
  expires = false;
  time = 0;
  await assert.rejects(check(), /timeout/);
  assert.equal(time, 1200000);
  urls = [link, refreshed];
  await assert.rejects(check());
  assert.equal(reads, 0);
});

test("only allowlisted values survive anywhere in exclusive evidence files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "portal-proof-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "proof.json");
  const proof = {
    deployment: {
      appBotLogin: true,
      taxonomy: true,
      contents: true,
      templates: false,
      statusBoard: false,
      driveFileOnly: true,
      driveRoundTrip: true,
      origin: 200,
      email: 200,
      inbox: true,
    },
    github: {
      marker: true,
      mentionFree: true,
      closed: true,
    },
    attachments: { initial: 200, expired: 401, refreshed: 206 },
    drive: {
      upload: { status: 308, range: "bytes=0-262143", completion: 201 },
      asset: {
        lookup: true,
        parentMatched: true,
        trashed: false,
        deleteStatus: 204,
        getStatus: 404,
      },
    },
  };
  const secret = {
    slug: "portal-app",
    login: "portal-app[bot]",
    jwt: "private",
    token: "private",
    number: 98765,
    title: "private",
    author: { login: "private" },
    url: "https://private.example",
    labels: ["private"],
    issue: { bodyHTML: "private" },
  };
  const dirty = JSON.parse(JSON.stringify(proof), (_key, v) =>
    typeof v === "object" ? { ...v, ...secret } : v,
  );
  probe.save(undefined, dirty);
  assert.deepEqual(readdirSync(dir), []);
  for (const appBotLogin of [false, undefined, "true", "portal-app[bot]"]) {
    assert.throws(() => probe.save(path, { deployment: { ...proof.deployment, appBotLogin } }));
  }
  for (const wrong of [
    { github: { ...proof.github, marker: false } },
    { drive: { ...proof.drive, upload: { ...proof.drive.upload, range: "private" } } },
  ]) {
    assert.throws(() => probe.save(path, wrong));
  }
  probe.save(path, dirty);
  assert.throws(() => probe.save(path, { github: proof.github }), /EEXIST/);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), proof);
});

test("merged configuration gates all network calls and runs drive alone without GitHub", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "portal-sandbox-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vars = {
    ...env,
    SANDBOX_CONFIG: join(dir, "sandbox.json"),
    PROBE_OUTPUT: join(dir, "output.json"),
  };
  writeFileSync(vars.SANDBOX_CONFIG, JSON.stringify(sandbox));
  const { requests } = mockDrive(t);
  for (const args of [["deployment"], ["contracts", "drive"]]) {
    await assert.rejects(probe.run(args, { ...vars, CONFIRM_SANDBOX: "wrong" }), /CONFIRM_SANDBOX/);
  }
  await assert.rejects(probe.run(["contracts", "drive", "attachments"], vars));
  assert.equal(requests.mock.callCount(), 0);
  await probe.run(["contracts", "drive"], vars);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(vars.PROBE_OUTPUT, "utf8"))), ["drive"]);
});

test("a confirmed Drive creation with a lost ID is recovered by private identity and removed", async (t) => {
  const { fake } = mockDrive(t, async (url, init, fake) => {
    const response = await fake.fetch(url, init);
    if (init.method === "PUT" && response.ok) return json({});
    return response;
  });
  await assert.rejects(probe.driveContract(sandbox));
  assert.equal(fake.files.size, 0);
});

test("unexpected first-chunk completion still removes the confirmed Asset", async (t) => {
  const { fake } = mockDrive(t, async (url, init, fake) => {
    if (init.method === "PUT") {
      fake.files.set("early", {
        name: "early",
        id: "early",
        parents: ["root"],
        appProperties: {},
        trashed: false,
        data: new Uint8Array(1),
      });
      return json({ id: "early" });
    }
    return fake.fetch(url, init);
  });
  await assert.rejects(probe.driveContract(sandbox));
  assert.equal(fake.files.size, 0);
});

test("CLI distinguishes safe diagnostics and never prints raw inputs or provider failures", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "portal-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "private-secret.json");
  writeFileSync(path, JSON.stringify(sandbox));
  const vars = { ...env, SANDBOX_CONFIG: path };
  const logs: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args.join(" ")));
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("https://private-secret/token");
  });
  for (const [args, input, expected] of [
    [["deployment"], { ...vars, CONFIRM_SANDBOX: "private-secret" }, /CONFIRM_SANDBOX/],
    [["contracts", "attachments"], vars, /ATTACHMENT_ISSUE/],
    [["contracts", "private-secret"], vars, /target/],
    [["contracts", "drive"], vars, /drive/i],
    [["contracts", "drive"], { ...vars, PROBE_OUTPUT: path }, /already exists/],
  ] as const) {
    assert.equal(await probe.cli([...args], input), 1);
    const message = logs.pop() ?? "";
    assert.match(message, expected);
    assert.doesNotMatch(message, /private-secret|https:|token|BEGIN PRIVATE KEY/);
  }
});

test("lost Drive creation responses identify the exact private portalId for recovery", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args.join(" ")));
  let created = "";
  mockDrive(t, async (url, init, fake) => {
    const response = await fake.fetch(url, init);
    if (init.method === "PUT" && response.ok) {
      created = [...fake.files.values()].at(-1)?.appProperties.portalId ?? "";
      throw Error("private-secret");
    }
    return response;
  });
  await assert.rejects(probe.driveContract(sandbox));
  assert.ok(created && logs.join(" ").includes(created));
  assert.doesNotMatch(logs.join(" "), /private-secret/);
});

test("close after failed deletion satisfies only a permission denial", async (t) => {
  const state = {
    logs: [] as string[],
    title: "",
    drop: false,
    deleted: json({ errors: [{ type: "FORBIDDEN", path: ["deleteIssue"] }] }),
    closes: 0,
  };
  t.mock.method(console, "error", (...args: unknown[]) => state.logs.push(args.join(" ")));
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/access_tokens")) return json({ token: "ghs_app" });
    const data = JSON.parse(String(init.body));
    if (url.endsWith("/issues")) {
      state.title = data.title;
      if (state.drop) throw Error("private-secret");
      return json({ node_id: "I", number: 42 }, 201);
    }
    if (data.query.includes("deleteIssue")) return state.deleted.clone();
    if (data.query.includes("updateIssue")) {
      state.closes++;
      return json({ data: { updateIssue: { issue: { id: "I", state: "CLOSED" } } } });
    }
    return json({ data: { node: { bodyHTML: "＠local" } } });
  });

  state.drop = true;
  await assert.rejects(probe.githubContract(sandbox));
  assert.match(state.title, /^portal-probe-/);
  assert.ok(state.logs.join(" ").includes(state.title));
  assert.doesNotMatch(state.logs.join(" "), /private-secret/);
  state.drop = false;

  let closes = 0;
  for (const failure of [
    json({ message: "You have exceeded a secondary rate limit" }, 403),
    json({}, 422),
    json({}, 429),
    json({}, 500),
    json({ errors: [{ type: "BAD_USER_INPUT" }] }),
    json({ errors: [{ type: "UNPROCESSABLE", path: ["deleteIssue"] }] }),
    json({ errors: [{ type: "FORBIDDEN" }, { type: "OTHER" }] }),
  ]) {
    state.deleted = failure;
    await assert.rejects(probe.githubContract(sandbox), /deletion/);
    assert.equal(state.closes, ++closes);
  }
  state.deleted = json({}, 403);
  assert.equal((await probe.githubContract(sandbox)).closed, true);
});
