import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("binds an External Identity only to the initiating session and signs back into that Member", async () => {
  const { login, request } = await api();
  const cookie = await login();
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/login/oauth/access_token")
      return Response.json({
        access_token: "ghu_example",
        expires_in: 28800,
        refresh_token: "ghr_example",
      });
    if (path === "/user")
      return Response.json({
        node_id: "U_1",
        login: "octo",
        avatar_url: "https://avatars.githubusercontent.com/u/1",
      });
    if (path === "/repos/demo/work") return Response.json({ permissions: { push: true } });
    throw Error(path);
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
  await expect((await request("/identity", undefined, cookie)).json()).resolves.toMatchObject({
    login: "octo",
    access: "write",
  });
  const next = await oauth("");
  const result = await request(next.path, undefined, next.header.trim().replace(/^; /, ""));
  expect(result.headers.get("set-cookie")).toContain("__Host-portal=");
  expect((await request(next.path, undefined, next.header)).status).toBe(403);
});

import { installation } from "../src/github.ts";
import worker from "../src/worker.ts";
import { network } from "./network.ts";

it("mints without D1 for the sandbox probe", async () => {
  const { bindings, handler } = await network();
  const probe = { ...bindings, DB: undefined };
  expect(await installation(probe)).toBe("ghs_app");
  expect(await installation(probe)).toBe("ghs_app_2");
  expect(handler.mints).toBe(2);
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
  await worker.scheduled({}, rotated);
  expect(handler.mints).toBe(4);
  await worker.scheduled({}, rotated);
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

it("uses native Task and restores proxied authorship despite an external edit", async () => {
  const { request, member, writes, bindings, issues } = await network();
  const { id } = await (await request("/me", undefined, member)).json<{ id: string }>();
  const created = await request("/issues", { title: "Walk", body: "Intro" }, member);
  expect(created.status).toBe(200);
  expect(writes[0].auth).toBe("Bearer ghs_app");
  expect(writes[0].variables.input).toMatchObject({
    issueTypeId: "T",
    title: "Walk",
    body: expect.stringContaining("portal:meta"),
  });
  issues[0].body = "Edited outside Portal";
  await worker.queue(
    { messages: [{ body: { reason: "edited", kind: "issues", node: "I_1", number: 1 } }] },
    bindings,
  );
  const read = await request("/issues/1", undefined, member);
  expect(await read.json()).toMatchObject({
    body: "Edited outside Portal",
    author: { id },
    canEdit: true,
  });
  expect((await request("/issues/1", { action: "edit", body: "Updated" }, member)).status).toBe(
    200,
  );
});
it("rejects edits by unrelated Members and preserves proxied ownership on moderation", async () => {
  const { request, handler, member, owner, writes } = await network();
  const read = handler.read;
  handler.read = () => ({ repository: repo });
  const edit = { action: "edit", body: "Changed" };
  expect((await request("/issues/1", edit, member)).status).toBe(403);
  expect(writes).toHaveLength(0);
  handler.read = read;
  await request("/issues", { title: "Walk", body: "Intro" }, member);
  handler.write = () => ({ updateIssue: { clientMutationId: null } });
  expect((await request("/issues/1", edit, owner)).status).toBe(200);
  const me = await (await request("/me", undefined, member)).json<{ id: string }>();
  expect(writes[1].variables.input.body).toContain(me.id);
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
it("chooses direct or proxied posting from current repository access", async () => {
  const { request, owner, writes, handler } = await network();
  let allowed = true;
  handler.extra = (url) => {
    if (url.endsWith("/access_token"))
      return Response.json({
        access_token: "ghu_writer",
        expires_in: 7200,
        refresh_token: "ghr_test",
      });
    if (url.endsWith("/user"))
      return Response.json({
        node_id: "U_1",
        login: "writer",
        avatar_url: "https://avatars.githubusercontent.com/u/1",
      });
    return allowed
      ? Response.json({ permissions: { push: true } })
      : new Response(null, { status: 404 });
  };
  const start = await request("/github", {}, owner);
  const { url } = await start.json<{ url: string }>();
  const state = new URL(url).searchParams.get("state");
  await request(
    `/callback?code=test&state=${state}`,
    undefined,
    `${owner}; ${start.headers.get("set-cookie")?.split(";")[0]}`,
  );
  const post = () => request("/issues", { title: "Ship", body: "Plan" }, owner);
  expect((await post()).status).toBe(200);
  expect(writes[0].variables.input.body).toBe("Plan");
  expect(writes[0].auth).toBe("Bearer ghu_writer");
  const { id } = await (await request("/me", undefined, owner)).json<{ id: string }>();
  handler.read = (q) =>
    q.includes("... on User{login}") ? { node: { login: "renamed" } } : { repository: repo };
  const before = handler.extra;
  handler.extra = (url, init) =>
    url.endsWith("/renamed/permission")
      ? Response.json({ permission: "read", user: { login: "renamed", node_id: "U_1" } })
      : before(url, init);
  await request("/issues", { title: "Ship", body: `@[${id}]` }, owner);
  expect(writes.at(-1)?.variables.input.body).toEqual("@renamed");
  allowed = false;
  expect((await post()).ok).toBe(true);
  expect(writes[2].auth).toBe("Bearer ghs_app");
  expect(writes[2].variables.input.body).toContain("portal:meta");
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

import { repo, root } from "./network.ts";

it("retains GitHub-only assignees and sends only new local assignments", async () => {
  const { request, member, owner, handler, writes, jobs } = await network();
  const { id } = await (await request("/me", undefined, member)).json<{ id: string }>();
  handler.read = () => ({
    repository: {
      ...repo,
      issue: { ...root, assignees: { nodes: [{ id: "U_Other", login: "other" }] } },
    },
  });
  handler.write = () => ({ updateIssue: { clientMutationId: null } });
  for (let i = 0; i < 2; i++)
    expect((await request("/issues/1", { action: "assign", assigned: [id] }, owner)).ok).toBe(true);
  expect(writes[0].variables.input.assigneeIds).toEqual(["U_Other"]);
  expect(jobs[0].targets).toEqual([id]);
  expect(jobs[1].targets).toEqual([]);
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
  for (const remove of [true, false])
    expect(
      (await request("/discussions/1", { action: "answer", node: "R", remove }, owner)).status,
    ).toBe(200);
  expect(writes.map((w) => w.variables.input.id)).toEqual(["R", "R"]);
});
