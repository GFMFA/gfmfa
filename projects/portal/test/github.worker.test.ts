import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { appBotLogin, installation } from "../src/github.ts";
import worker from "../src/worker.ts";
import { api } from "./fixture.ts";
import { network, repo, root } from "./network.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("binds a read-only External Identity without storing tokens or probing repo permissions", async () => {
  const { login, request } = await api();
  const cookie = await login();
  const calledPaths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    calledPaths.push(path);
    if (path === "/login/oauth/access_token") {
      return Response.json({ access_token: "ghu_ephemeral" });
    }
    if (path === "/user") {
      return Response.json({
        node_id: "U_1",
        login: "octo",
        avatar_url: "https://avatars.githubusercontent.com/u/1",
      });
    }
    throw Error(`Unexpected call: ${path}`);
  });

  async function oauth(session: string) {
    const start = await request("/github", {}, session);
    expect(start.ok).toBe(true);
    const { url } = await start.json<{ url: string }>();
    const state = new URL(url).searchParams.get("state");
    return {
      path: `/callback?code=test&state=${state}`,
      header: `${session}; ${start.headers.get("set-cookie")?.split(";")[0]}`,
    };
  }

  const first = await oauth(cookie);
  expect((await request(first.path, undefined, cookie)).status).toBe(403);
  expect((await request(first.path, undefined, first.header)).status).toBe(302);
  expect(calledPaths).toEqual(["/login/oauth/access_token", "/user"]);
  const identity = await (await request("/identity", undefined, cookie)).json<
    Record<string, unknown>
  >();
  expect(identity).toEqual({
    login: "octo",
    avatar: "https://avatars.githubusercontent.com/u/1",
  });

  const next = await oauth("");
  const result = await request(next.path, undefined, next.header.trim().replace(/^; /, ""));
  expect(result.headers.get("set-cookie")).toContain("__Host-portal=");
  expect((await request(next.path, undefined, next.header)).status).toBe(403);
});

it("mints without D1 for the sandbox probe", async () => {
  const { bindings, handler } = await network();
  const probe = { ...bindings, DB: undefined };
  expect(await installation(probe)).toBe("ghs_app");
  expect(await installation(probe)).toBe("ghs_app_2");
  expect(handler.mints).toBe(2);
});

it("isolates malformed and alias YAML templates per file, keys submissions by filename, and exposes diagnostics only to admins", async () => {
  const { handler, member, owner, request, bindings } = await network();
  handler.templateFiles = {
    "config.yml": "blank_issues_enabled: false",
    "Bug Report.yml":
      "name: Bug\ntype: Bug\nbody:\n  - type: textarea\n    attributes: {label: Details}\n    validations: {required: true}",
    "broken.yml": "name: Broken\nbody: [",
    "alias.yml": "base: &b\n  label: Info\nname: Alias\nbody:\n  - type: input\n    attributes: *b",
  };
  const ownerOpts = await (await request("/options", undefined, owner)).json<{
    forms: { file: string; name: string }[];
    blank: boolean;
    diagnostics?: { file: string; reason: string }[];
  }>();
  expect(ownerOpts.forms).toMatchObject([{ file: "Bug Report.yml", name: "Bug" }]);
  expect(ownerOpts.blank).toBe(false);
  expect(ownerOpts.diagnostics).toMatchObject([
    { file: "broken.yml", reason: "Invalid YAML syntax" },
    { file: "alias.yml", reason: "YAML aliases are not supported" },
  ]);

  const memberOpts = await (await request("/options", undefined, member)).json<{
    forms: { file: string; name: string }[];
    blank: boolean;
    diagnostics?: unknown;
  }>();
  expect(memberOpts.forms).toMatchObject([{ file: "Bug Report.yml", name: "Bug" }]);
  expect(memberOpts.blank).toBe(false);
  expect(memberOpts.diagnostics).toBeUndefined();

  // Adding a new template before Bug Report.yml does not shift filename-keyed submission.
  handler.templateFiles = {
    "A-Task.yml":
      "name: Task\ntype: Task\nbody:\n  - type: input\n    attributes: {label: Summary}\n    validations: {required: true}",
    ...handler.templateFiles,
  };
  await bindings.DB.prepare("DELETE FROM cache WHERE key='templates'").run();
  expect(
    (
      await request(
        "/issues",
        { title: "Crash", form: "Bug Report.yml", values: ["Stack trace"] },
        member,
      )
    ).status,
  ).toBe(200);
  expect(
    (await request("/issues", { title: "Missing", form: "removed.yml", values: ["Body"] }, member))
      .status,
  ).toBe(400);
});

it("refreshes templates but reuses the installation token after a signed webhook", async () => {
  const { bindings, handler, jobs, member, request } = await network();
  const options = async () =>
    (await request("/options", undefined, member)).json<{ forms: unknown[] }>();
  expect((await options()).forms).toHaveLength(0);
  handler.templates = true;
  expect((await options()).forms).toHaveLength(0);
  expect(handler.mints).toBe(1);

  const body = JSON.stringify({
    repository: { full_name: bindings.REPO },
    issue: { number: 1, node_id: "I_1" },
    action: "closed",
  });
  const signature = createHmac("sha256", bindings.WEBHOOK).update(body).digest("hex");
  const response = await worker.fetch(
    new Request(`${bindings.ORIGIN}/webhook`, {
      method: "POST",
      body,
      headers: {
        "X-Hub-Signature-256": `sha256=${signature}`,
        "X-GitHub-Delivery": crypto.randomUUID(),
        "X-GitHub-Event": "issues",
      },
    }),
    bindings,
  );
  expect(response.ok).toBe(true);
  expect(jobs).toHaveLength(1);
  await worker.queue({ messages: [{ body: jobs[0] }] }, bindings);
  expect((await options()).forms).toHaveLength(3);
  expect(handler.mints).toBe(1);
});

it("reuses an encrypted installation token until five minutes before GitHub expiry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { handler, request, bindings, member, writes } = await network();
  handler.lifetime = 1200;
  async function publish() {
    expect((await request("/issues", { title: "Walk", body: "Intro" }, member)).ok).toBe(true);
    return writes.at(-1)?.auth;
  }
  const first = await publish();
  vi.setSystemTime(Date.now() + 899000);
  expect(await publish()).toBe(first);
  expect(handler.mints).toBe(1);
  const row = await bindings.DB.prepare(
    "SELECT value FROM cache WHERE key='installation'",
  ).first<string>("value");
  expect(row).toBeTruthy();
  expect(row).not.toContain("ghs_app");

  vi.setSystemTime(Date.now() + 1000);
  const second = await publish();
  expect(second).not.toBe(first);
  expect(handler.mints).toBe(2);
  await bindings.DB.prepare("UPDATE cache SET value='corrupt' WHERE key='installation'").run();
  const third = await publish();
  expect(third).not.toBe(second);
  expect(await publish()).toBe(third);
  expect(handler.mints).toBe(3);

  const rotated = { ...bindings, KEY: crypto.randomUUID() };
  expect(await installation(rotated)).toBe("ghs_app_4");
  expect(await installation(rotated)).toBe("ghs_app_4");
  expect(handler.mints).toBe(4);
});

it("does not extend the encrypted installation deadline when the cache column changes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { bindings, handler } = await network();
  handler.lifetime = 1200;
  const first = await installation(bindings);
  await bindings.DB.prepare("UPDATE cache SET expires=expires+3600 WHERE key='installation'").run();
  vi.setSystemTime(Date.now() + 900000);
  expect(await installation(bindings)).not.toBe(first);
  expect(handler.mints).toBe(2);
});

it.each(["CLIENT", "INSTALLATION"])("binds the installation cache to %s", async (field) => {
  const { bindings, handler } = await network();
  const first = await installation(bindings);
  const changed = { ...bindings, [field]: "2" };
  const fresh = await installation(changed);
  expect(fresh).not.toBe(first);
  expect(await installation(changed)).toBe(fresh);
  expect(handler.mints).toBe(2);
});

it("caches the GitHub App bot login per CLIENT and recovers from corrupt cache entries", async () => {
  const { bindings, handler } = await network();
  expect(await appBotLogin(bindings)).toBe("portal[bot]");
  expect(await appBotLogin(bindings)).toBe("portal[bot]");
  expect(handler.appLookups).toBe(1);

  await bindings.DB.prepare("UPDATE cache SET value='corrupt' WHERE key='app_bot'").run();
  expect(await appBotLogin(bindings)).toBe("portal[bot]");
  expect(handler.appLookups).toBe(2);

  const rotated = { ...bindings, CLIENT: "2" };
  expect(await appBotLogin(rotated)).toBe("portal[bot]");
  expect(await appBotLogin(rotated)).toBe("portal[bot]");
  expect(handler.appLookups).toBe(3);
});

it("rejects already expired installation tokens from GitHub", async () => {
  const { bindings, handler } = await network();
  handler.lifetime = -1;
  await expect(installation(bindings)).rejects.toMatchObject({ status: 502 });
  await expect(installation({ ...bindings, DB: undefined })).rejects.toMatchObject({ status: 502 });
});

it("bounds installation caching when expiry is missing or imminent", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { handler, request, member } = await network();
  const read = async () => expect((await request("/issues", undefined, member)).ok).toBe(true);
  handler.lifetime = undefined;
  await read();
  vi.setSystemTime(Date.now() + 3299000);
  await read();
  expect(handler.mints).toBe(1);
  handler.lifetime = 300;
  vi.setSystemTime(Date.now() + 1000);
  await read();
  await read();
  expect(handler.mints).toBe(3);
});

it("publishes clean zero-injection Markdown via installation token and claims native GitHub posts via External Identity", async () => {
  const { request, member, connect, writes, bindings, issues } = await network();
  await connect();
  const me = await (await request("/me", undefined, member)).json<{ id: string; name: string }>();

  const created = await request("/issues", { title: "Walk", body: `Hello @[${me.id}]` }, member);
  expect(created.status).toBe(200);
  expect(writes[0].auth).toBe("Bearer ghs_app");
  expect(writes[0].variables.input).toEqual({
    repositoryId: "R",
    title: "Walk",
    body: `Hello ＠${me.name}`,
    issueTypeId: "T",
    labelIds: [],
  });
  expect(String(writes[0].variables.input.body)).not.toContain("portal:meta");
  expect(String(writes[0].variables.input.body)).not.toContain("<sub>");

  // Native GitHub issue authored directly by U_1 claims to the bound Member automatically.
  issues.push({
    ...root,
    id: "I_native",
    number: 2,
    title: "Direct on GitHub",
    body: "Written via CLI",
    url: "https://github.com/demo/work/issues/2",
    updatedAt: new Date().toISOString(),
  });
  const nativeRead = await (await request("/issues/2", undefined, member)).json();
  expect(nativeRead).toMatchObject({
    body: "Written via CLI",
    author: { id: me.id },
    canEdit: true,
  });
  expect(
    (await request("/issues/2", { action: "edit", body: "Updated via Portal" }, member)).status,
  ).toBe(200);
  expect(writes[1].auth).toBe("Bearer ghs_app");
  expect(writes[1].variables.input.body).toBe("Updated via Portal");

  // External edits never revoke Sidecar authorship.
  issues[0].body = "Edited outside Portal";
  await worker.queue(
    { messages: [{ body: { reason: "edited", kind: "issues", node: "I_1", number: 1 } }] },
    bindings,
  );
  expect(await (await request("/issues/1", undefined, member)).json()).toMatchObject({
    body: "Edited outside Portal",
    author: { id: me.id },
    canEdit: true,
  });
});

it("manages Portal Assignments purely in D1 without writing to GitHub", async () => {
  const { request, member, owner, writes, jobs } = await network();
  const { id } = await (await request("/me", undefined, member)).json<{ id: string }>();
  expect((await request("/issues", { title: "Walk", body: "Intro" }, owner)).status).toBe(200);
  expect(writes).toHaveLength(1);

  expect((await request("/issues/1", { action: "assign", assigned: [id] }, owner)).status).toBe(
    200,
  );
  // Zero additional GitHub mutations for Assignments!
  expect(writes).toHaveLength(1);
  expect(jobs.at(-1)).toMatchObject({ reason: "assign", targets: [id] });
  expect(await (await request("/issues/1", undefined, member)).json()).toMatchObject({
    assignees: [{ id }],
  });

  // Re-assigning the same Member emits no new assignment notification targets.
  expect((await request("/issues/1", { action: "assign", assigned: [id] }, owner)).status).toBe(
    200,
  );
  expect(writes).toHaveLength(1);
  expect(jobs).toHaveLength(2);

  // Unrelated Member cannot change Assignments.
  expect((await request("/issues/1", { action: "assign", assigned: [] }, member)).status).toBe(403);
});

it("rejects removed GitHub-coupled reaction and vote actions", async () => {
  const { request, owner } = await network();
  await request("/discussions", { title: "Idea", body: "Text", category: "general" }, owner);
  expect(
    (await request("/discussions/1", { action: "reaction", reaction: "THUMBS_UP" }, owner)).status,
  ).toBe(400);
  expect((await request("/discussions/1", { action: "vote" }, owner)).status).toBe(400);
});

it("rejects edits by unrelated Members and preserves authorship on admin moderation", async () => {
  const { request, handler, member, owner, writes } = await network();
  const read = handler.read;
  handler.read = () => ({ repository: repo });
  const edit = { action: "edit", body: "Changed" };
  expect((await request("/issues/1", edit, member)).status).toBe(403);
  expect(writes).toHaveLength(0);
  handler.read = read;
  await request("/issues", { title: "Walk", body: "Intro" }, member);
  const me = await (await request("/me", undefined, member)).json<{ id: string }>();
  expect((await request("/issues/1", edit, owner)).status).toBe(200);
  expect(writes[1].variables.input.body).toBe("Changed");
  expect(await (await request("/issues/1", undefined, member)).json()).toMatchObject({
    author: { id: me.id },
    canEdit: true,
  });
  expect((await request("/issues/1", { action: "state", state: "CLOSED" }, member)).ok).toBe(true);
});

it("maps board cards by repository and refuses unrelated project items", async () => {
  const { owner, request, handler, writes } = await network();
  const pageInfo = { hasNextPage: false };
  const card = {
    id: "P1",
    content: {
      id: "I_1",
      number: 1,
      title: "Walk",
      repository: { nameWithOwner: "demo/work" },
      url: "https://github.com/demo/work/issues/1",
    },
  };
  const project = {
    id: "P",
    title: "Work",
    number: 1,
    field: { id: "F", options: [{ id: "O", name: "Done" }] },
    items: {
      pageInfo,
      nodes: [
        card,
        { id: "P2", content: { ...card.content, repository: { nameWithOwner: "demo/other" } } },
      ],
    },
  };
  handler.read = (q) =>
    q.includes("organization")
      ? { organization: { projectsV2: { nodes: [project], pageInfo }, projectV2: project } }
      : { repository: { issue: { ...card.content, comments: { pageInfo, nodes: [] } } } };
  handler.write = () => ({ updateProjectV2ItemFieldValue: { clientMutationId: null } });
  const boards = await request("/boards", undefined, owner);
  expect(await boards.json()).toMatchObject([{ cards: [{ external: false }, { external: true }] }]);
  const change = { project: 1, item: "P2", option: "O" };
  expect((await request("/status/1", change, owner)).status).toBe(403);
  expect(writes).toHaveLength(0);
  expect((await request("/status/1", { ...change, item: "P1" }, owner)).ok).toBe(true);
});

it("loads subsequent reply pages for the same discussion comment", async () => {
  const { request, handler, member } = await network();
  const post = {
    id: "D",
    body: "Note",
    labels: { nodes: [] },
    comments: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          id: "C",
          body: "Top",
          replies: {
            nodes: [{ id: "R", body: "First" }],
            pageInfo: { hasNextPage: true, endCursor: "more" },
            totalCount: 2,
          },
        },
      ],
    },
  };
  handler.read = (q) =>
    q.includes("DiscussionComment")
      ? {
          node: {
            replies: { nodes: [{ id: "R2", body: "Last" }], pageInfo: { hasNextPage: false } },
          },
        }
      : { repository: { discussion: post } };
  expect(await (await request("/discussions/1", undefined, member)).json()).toMatchObject({
    comments: [{ replies: [{ body: "First" }, { body: "Last" }] }],
  });
});

it("allows a discussion owner to mark and unmark a threaded answer", async () => {
  const { request, owner, handler, writes } = await network();
  handler.read = () => ({
    repository: {
      discussion: {
        ...root,
        id: "D",
        category: { isAnswerable: true },
        comments: {
          pageInfo: {},
          nodes: [
            {
              id: "C",
              body: "Top",
              replies: {
                nodes: [{ id: "R", body: "Reply", isAnswer: true }],
                totalCount: 1,
                pageInfo: {},
              },
            },
          ],
        },
      },
    },
  });
  handler.write = (q) =>
    q.includes("unmarkDiscussion")
      ? { unmarkDiscussionCommentAsAnswer: {} }
      : { markDiscussionCommentAsAnswer: {} };
  for (const remove of [true, false]) {
    expect(
      (await request("/discussions/1", { action: "answer", node: "R", remove }, owner)).status,
    ).toBe(200);
  }
  expect(writes.map((w) => w.variables.input.id)).toEqual(["R", "R"]);
});
