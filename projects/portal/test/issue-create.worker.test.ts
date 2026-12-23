import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { network, repo, root } from "./network.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function issueCreation() {
  const f = await network();
  const { issues } = f;
  const me = await (await f.request("/me", undefined, f.member)).json<{ id: string }>();
  const requestId = crypto.randomUUID();
  const submit = () => f.request("/issues", { title: "Walk", body: "Intro", requestId }, f.member);
  const read = async () => (await f.request("/issues/1", undefined, f.member)).json();
  const edit = () => f.request("/issues/1", { action: "edit", body: "Revised" }, f.member);
  const refresh = () =>
    worker.queue(
      { messages: [{ body: { reason: "opened", kind: "issues", number: 1, node: "I_1" } }] },
      f.bindings,
    );
  return { ...f, requestId, me, issues, submit, read, edit, refresh };
}

it("returns the confirmed GitHub issue and recovers its proxy author after a failed Sidecar insert", async () => {
  const f = await issueCreation();
  f.faults.afterCommit = 2;
  const result = await f.submit();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ id: "I_1", number: 1 });
  expect(f.issues).toHaveLength(1);
  expect(f.issues[0].body).toContain(f.me.id);
  expect(f.jobs).toHaveLength(1);
  await f.refresh();
  expect(await f.read()).toMatchObject({ author: { id: f.me.id }, canEdit: true });
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  expect(await f.read()).toMatchObject({ body: "Intro", author: { id: f.me.id }, canEdit: true });
  expect(f.writes).toHaveLength(1);
  expect(await (await f.submit()).json()).toMatchObject({ id: "I_1", number: 1 });
  expect(f.issues).toHaveLength(1);
  expect((await f.edit()).status).toBe(200);
});

it("keeps authorship and retries delivery without recreating the Issue after Queue failure", async () => {
  const f = await issueCreation();
  vi.spyOn(f.bindings.EVENTS, "send").mockRejectedValueOnce(new Error("queue unavailable"));
  const result = await f.submit();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ id: "I_1", number: 1 });
  expect(f.jobs).toHaveLength(0);
  expect(await f.read()).toMatchObject({ author: { id: f.me.id }, canEdit: true });
  expect(await (await f.submit()).json()).toMatchObject({ id: "I_1", number: 1 });
  expect(f.issues).toHaveLength(1);
  const one = { nodes: f.issues, totalCount: 1, pageInfo: { hasNextPage: false } };
  f.handler.read = () => ({
    repository: {
      ...repo,
      issue: f.issues[0],
      issues: one,
      discussions: { ...one, totalCount: 0, nodes: [] },
    },
  });
  await worker.scheduled({}, f.bindings);
  await worker.scheduled({}, f.bindings);
  expect(f.jobs).toMatchObject([{ node: "I_1", number: 1, actor: f.me.id, reason: "create" }]);
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);

  expect((await f.edit()).status).toBe(200);
});
it("replays the original result without relying on another upstream read", async () => {
  const f = await issueCreation();
  expect((await f.submit()).status).toBe(200);
  f.handler.read = () => {
    throw Error("unavailable");
  };
  expect(await (await f.submit()).json()).toMatchObject({ id: "I_1", number: 1 });
  expect(f.writes).toHaveLength(1);
});

it("does not take ownership from an untrusted Markdown header and scopes request IDs to the member", async () => {
  const f = await issueCreation();
  const input = { title: "Walk", body: "Intro", requestId: f.requestId };
  const ownerIssue = await f.request("/issues", input, f.owner);
  expect(ownerIssue.status).toBe(200);
  const first = f.issues[0];
  const other = await f.submit();
  expect(await other.json()).toMatchObject({ number: 2 });
  first.body = f.issues[1].body;
  await f.refresh();
  expect((await f.edit()).status).toBe(403);
  expect((await f.request("/issues", { ...input, body: "New" }, f.member)).status).toBe(409);
  expect(f.issues).toHaveLength(2);
});
it("allows a fresh attempt after GitHub definitively rejects the creation", async () => {
  const f = await issueCreation();
  const upstream = f.handler.write;
  f.handler.write = () => ({ createIssue: null });
  f.handler.errors = [{ type: "FORBIDDEN", path: ["createIssue"] }];
  expect((await f.submit()).status).toBe(502);
  f.handler.write = upstream;
  f.handler.errors = undefined;
  expect((await f.submit()).status).toBe(200);
  expect(f.issues).toHaveLength(1);
});
it("does not replay an ambiguous upstream mutation", async () => {
  const f = await issueCreation();
  f.handler.write = () => {
    throw Error("connection interrupted");
  };
  expect((await f.submit()).ok).toBe(false);
  expect((await f.submit()).status).toBe(409);
  expect(f.writes).toHaveLength(1);
});
it("preserves a newer assignment when a delayed job repairs missing authorship", async () => {
  const f = await issueCreation();
  f.faults.afterCommit = 2;
  expect((await f.submit()).status).toBe(200);
  expect(
    (await f.request("/issues/1", { action: "assign", assigned: [f.me.id] }, f.owner)).status,
  ).toBe(200);
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  expect(await f.read()).toMatchObject({
    author: { id: f.me.id },
    assignees: [{ id: f.me.id }],
    canEdit: true,
  });
});
it("cannot grant edit rights with a copied attribution header on an unrelated upstream issue", async () => {
  const f = await issueCreation();
  f.issues.push({
    ...root,
    updatedAt: new Date().toISOString(),
    url: "https://example.test/",
    author: { login: "outsider" },
    body: `<!-- portal:meta {"author":"${f.me.id}"} -->\n<sub>By: Example</sub>\n\nHello`,
  });
  await f.refresh();
  expect(await f.read()).toMatchObject({ author: { login: "outsider" }, canEdit: false });
  expect((await f.edit()).status).toBe(403);
  expect(f.writes).toHaveLength(0);
});
it("stops resending repair messages once the canonical issue is gone", async () => {
  const f = await issueCreation();
  f.faults.afterCommit = 2;
  await f.submit();
  const empty = { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false } };
  f.handler.read = () => ({
    repository: { ...repo, issue: null, issues: empty, discussions: empty },
  });
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  await worker.scheduled({}, f.bindings);
  expect(f.jobs).toHaveLength(1);
});
it("preserves a confirmed issue through an outage of the receipt write", async () => {
  const f = await issueCreation();
  f.faults.afterCommit = 1;
  const result = await f.submit();
  expect(await result.json()).toMatchObject({ number: 1 });
  expect((await f.submit()).status).toBe(409);
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  expect((await f.edit()).status).toBe(200);
  expect(await (await f.submit()).json()).toMatchObject({ number: 1 });
  expect(f.issues).toHaveLength(1);
});
it("allows at most one GitHub write for concurrent submits of the same form", async () => {
  const f = await issueCreation();
  const statuses = (await Promise.all([f.submit(), f.submit()])).map((r) => r.status).sort();
  expect(statuses[0]).toBe(200);
  expect([200, 409]).toContain(statuses[1]);
  expect(f.issues).toHaveLength(1);
});
it("warns when neither D1 nor Queue can retain the confirmed mapping", async () => {
  const f = await issueCreation();
  f.faults.afterCommit = 1;
  vi.spyOn(f.bindings.EVENTS, "send").mockRejectedValueOnce(new Error("queue unavailable"));
  const result = await f.submit();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ number: 1, recoveryRequired: true });
  expect((await f.submit()).status).toBe(409);
  expect(f.issues).toHaveLength(1);
});

it.each([
  "RATE_LIMITED",
  "MAX_NODE_LIMIT_EXCEEDED",
  "GRAPHQL_VALIDATION_FAILED",
  "VALIDATION_FAILED",
  "BAD_USER_INPUT",
])("releases a request after pre-execution %s without arming a D1 failure", async (type) => {
  const f = await issueCreation();
  const write = f.handler.write;
  f.handler.write = () => (type === "RATE_LIMITED" ? null : undefined);
  f.handler.errors = [{ type }];
  f.faults.afterCommit = 1;
  expect((await f.submit()).status).toBe(502);
  f.faults.afterCommit = 0;
  f.handler.errors = undefined;
  f.handler.write = write;
  expect((await f.submit()).status).toBe(200);
  expect(f.issues).toHaveLength(1);
});
it("retains an ambiguous execution with a nested error path", async () => {
  const f = await issueCreation();
  f.handler.errors = [{ type: "RATE_LIMITED", path: ["createIssue", "issue"] }];
  expect((await f.submit()).status).toBe(502);
  expect((await f.submit()).status).toBe(409);
  expect(f.issues).toHaveLength(1);
});

it("keeps the reservation when a pathless error accompanies a null mutation field", async () => {
  const f = await issueCreation();
  f.handler.write = () => ({ createIssue: null });
  f.handler.errors = [{ type: "BAD_USER_INPUT" }];
  expect((await f.submit()).status).toBe(502);
  expect((await f.submit()).status).toBe(409);
});
