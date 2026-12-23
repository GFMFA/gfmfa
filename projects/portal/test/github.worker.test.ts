import { afterEach, expect, it, vi } from "vitest";
import { api } from "./fixture.ts";

afterEach(() => {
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

import { network } from "./network.ts";

it("uses native Task and restores proxied authorship despite an external edit", async () => {
  const { request, member, writes } = await network();
  const created = await request("/issues", { title: "Walk", body: "Intro" }, member);
  expect(created.status).toBe(200);
  expect(writes[0].auth).toBe("Bearer ghs_app");
  expect(writes[0].variables.input).toMatchObject({
    issueTypeId: "T",
    title: "Walk",
    body: expect.stringContaining("portal:meta"),
  });
  const read = await request("/issues/1", undefined, member);
  expect(await read.json()).toMatchObject({ body: "Intro", author: { name: "Example" } });
});
it("rejects edits by unrelated Members and preserves proxied ownership on moderation", async () => {
  const { request, handler, member, owner, writes } = await network();
  const edit = { action: "edit", body: "Changed" };
  expect((await request("/issues/1", edit, member)).status).toBe(403);
  expect(writes).toHaveLength(0);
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
  allowed = false;
  expect((await post()).ok).toBe(true);
  expect(writes[1].auth).toBe("Bearer ghs_app");
  expect(writes[1].variables.input.body).toContain("portal:meta");
});
