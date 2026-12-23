import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { network, repo, root } from "./network.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function issueCreation() {
  const f = await network();
  const issues: (Omit<typeof root, "author"> & { author: { login: string } })[] = [];
  f.handler.write = (query) => {
    if (query.includes("updateIssue")) return { updateIssue: { clientMutationId: null } };
    const input = f.writes.at(-1)?.variables.input;
    const number = issues.length + 1;
    const issue = {
      ...root,
      id: `I_${number}`,
      number,
      author: { login: "portal[bot]" },
      title: String(input?.title),
      body: String(input?.body),
    };
    issues.push(issue);
    return { createIssue: { issue: { id: issue.id, number } } };
  };
  f.handler.read = () => ({ repository: { ...repo, issue: issues[0] } });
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
  await f.bindings.DB.prepare(
    "CREATE TRIGGER fail_author BEFORE INSERT ON sidecars WHEN NEW.node='I_1' BEGIN SELECT RAISE(ABORT,'simulated outage'); END",
  ).run();
  const result = await f.submit();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ id: "I_1", number: 1 });
  expect(f.issues).toHaveLength(1);
  expect(f.issues[0].body).toContain(f.me.id);
  expect(f.jobs).toHaveLength(1);
  await f.bindings.DB.prepare("DROP TRIGGER fail_author").run();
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
