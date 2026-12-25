import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { network } from "./network.ts";

afterEach(() => vi.unstubAllGlobals());

it("confirms and replays a discussion despite Sidecar failure using the installation token", async () => {
  const f = await network();
  const input = {
    title: "Sketch",
    body: "Details",
    category: "general",
    requestId: crypto.randomUUID(),
  };
  const submit = () => f.request("/discussions", input, f.member);
  f.faults.afterCommit = 2;
  const result = await submit();
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: "D_1", number: 1 });
  expect(await (await submit()).json()).toEqual({ id: "D_1", number: 1 });
  expect((await f.request("/issues", input, f.member)).status).toBe(409);
  expect(f.discussions).toHaveLength(1);
  expect(f.writes[0].auth).toBe("Bearer ghs_app");
  f.discussions[0].body = "Changed on GitHub";
  await worker.queue({ messages: f.jobs.map((body) => ({ body })) }, f.bindings);
  expect(
    (await f.request("/discussions/1", { action: "edit", body: "More" }, f.member)).status,
  ).toBe(200);
});

for (const kind of ["issues", "discussions"] as const) {
  it("repairs a " + kind + " comment from the scheduled receipt", async () => {
    const f = await network();
    await f.request("/" + kind, { title: "Walk", body: "Intro", category: "general" }, f.owner);
    const path = "/" + kind + "/1";
    const input = { action: "comment", body: "Hello", requestId: crypto.randomUUID() };
    const submit = () => f.request(path, input, f.member);
    f.faults.afterCommit = 2;
    f.faults.queue = true;
    const result = await submit();
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ number: 1, id: "C_1" });
    expect(await (await submit()).json()).toEqual({ number: 1, id: "C_1" });
    expect((await f.request(path, { ...input, body: "Different" }, f.member)).status).toBe(409);
    const comments = f[kind][0].comments.nodes;
    expect(comments).toHaveLength(1);
    expect(f.writes.at(-1)?.auth).toBe("Bearer ghs_app");
    f.faults.queue = false;
    await worker.scheduled({}, f.bindings);
    expect(f.jobs.at(-1)).toMatchObject({ reason: "comment", node: "C_1" });
    expect(await (await f.request(path, undefined, f.member)).json()).toMatchObject({
      comments: [{ canEdit: true }],
    });
    expect(
      (await f.request(path, { action: "edit", node: "C_1", body: "Corrected" }, f.member)).ok,
    ).toBe(true);
    expect((await f.request(path, { action: "delete", node: "C_1" }, f.member)).ok).toBe(true);
  });
}

it("replays a reply after Queue restores the receipt, but allows independent unkeyed comments", async () => {
  const f = await network();
  await f.request("/discussions", { title: "Sketch", body: "Intro", category: "general" }, f.owner);
  const path = "/discussions/1";
  const input = { action: "comment", body: "Hello" };
  for (let i = 0; i < 2; i++) expect((await f.request(path, input, f.member)).ok).toBe(true);
  const reply = { ...input, node: "C_1", requestId: crypto.randomUUID() };
  const submit = () => f.request(path, reply, f.member);
  f.faults.afterCommit = 1;
  expect(await (await submit()).json()).toEqual({ id: "C_3", number: 1 });
  expect((await submit()).status).toBe(409);
  await worker.queue({ messages: [{ body: f.jobs[3] }] }, f.bindings);
  expect((await f.request(path, { ...reply, node: "C_2" }, f.member)).status).toBe(409);
  expect(await (await submit()).json()).toEqual({ id: "C_3", number: 1 });
  expect(await (await f.request(path, undefined, f.member)).json()).toMatchObject({
    comments: [{ replies: [{ id: "C_3", canEdit: true }] }, { replies: [] }],
  });
});

it("repairs failed discussion labels without creating or labeling twice", async () => {
  const f = await network();
  const write = f.handler.write;
  f.handler.write = (q) =>
    q.includes("addLabelsToLabelable") ? { addLabelsToLabelable: null } : write(q);
  const input = {
    title: "A",
    body: "Intro",
    category: "general",
    labels: ["Design"],
    requestId: crypto.randomUUID(),
  };
  const submit = () => f.request("/discussions", input, f.member);
  expect((await submit()).status).toBe(200);
  expect(f.discussions[0].labels.nodes).toEqual([]);
  f.handler.write = write;
  const read = f.handler.read;
  f.handler.read = () => ({ repository: { discussion: null } });
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  expect(f.writes).toHaveLength(2);
  f.handler.read = read;
  await worker.scheduled({}, f.bindings);
  expect(f.jobs).toHaveLength(2);
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  expect(f.discussions[0].labels.nodes).toMatchObject([{ name: "Design" }]);
  f.discussions[0].labels.nodes = [];
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  await worker.scheduled({}, f.bindings);
  expect((await submit()).status).toBe(200);
  expect(f.discussions).toHaveLength(1);
  expect(f.discussions[0].labels.nodes).toEqual([]);
});

it("queues edit, state, assign and board notifications via outbox after an outage without repeating GitHub mutations", async () => {
  const f = await network();
  const { id } = await (await f.request("/me", undefined, f.member)).json<{ id: string }>();
  await f.request("/issues", { title: "A", body: "Start" }, f.owner);
  f.faults.queue = true;
  for (const body of [
    { action: "edit", body: "Revised" },
    { action: "assign", assigned: [id] },
    { action: "state", state: "CLOSED" },
  ]) {
    expect((await f.request("/issues/1", body, f.owner)).status).toBe(200);
  }
  expect(
    (await f.request("/status/1", { project: 1, item: "P1", option: "O" }, f.owner)).status,
  ).toBe(200);
  expect(f.jobs).toHaveLength(1);
  f.faults.queue = false;
  await worker.scheduled({}, f.bindings);
  await worker.scheduled({}, f.bindings);
  expect(f.jobs.map((j) => j.reason)).toEqual(["create", "edit", "assign", "state", "state"]);
  // Create + edit + state + board status = 4 GitHub writes (assign is pure D1!).
  expect(f.writes).toHaveLength(4);
  expect(f.issues[0]).toMatchObject({ state: "CLOSED", body: "Revised" });
  expect(await (await f.request("/boards", undefined, f.owner)).json()).toMatchObject([
    { cards: [{ value: { optionId: "O" } }] },
  ]);
});

it("retains the only queued receipt even if GitHub is unavailable during refresh", async () => {
  const f = await network();
  const input = {
    title: "Opening",
    body: "Hello",
    category: "general",
    requestId: crypto.randomUUID(),
  };
  const submit = () => f.request("/discussions", input, f.member);
  f.faults.afterCommit = 1;
  expect((await submit()).status).toBe(200);
  f.handler.read = () => {
    throw Error("GitHub unavailable");
  };
  await expect(
    worker.queue({ messages: f.jobs.map((body) => ({ body })) }, f.bindings),
  ).rejects.toThrow();
  const replay = await submit();
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual({ id: "D_1", number: 1 });
  expect(f.writes).toHaveLength(1);
});

it("retries beyond a full batch of missing label targets", async () => {
  const f = await network();
  const write = f.handler.write;
  f.handler.write = (q) =>
    q.includes("addLabelsToLabelable") ? { addLabelsToLabelable: null } : write(q);
  f.faults.queue = true;
  for (let n = 0; n < 50; n++) {
    expect(
      (
        await f.request(
          "/discussions",
          { title: "A", body: "B", category: "general", labels: ["Design"] },
          f.owner,
        )
      ).ok,
    ).toBe(true);
  }
  expect((await f.request("/issues", { title: "Last", body: "C" }, f.owner)).ok).toBe(true);
  f.faults.queue = false;
  await worker.scheduled({}, f.bindings);
  await worker.scheduled({}, f.bindings);
  expect(f.jobs.some((j) => j.node === "I_51")).toBe(true);
}, 30000);

it("keeps board status on the selected card", async () => {
  const f = await network();
  for (const title of ["One", "Two"]) await f.request("/issues", { title, body: "Start" }, f.owner);
  expect((await f.request("/status/1", { project: 1, item: "P1", option: "O" }, f.owner)).ok).toBe(
    true,
  );
  expect(await (await f.request("/boards", undefined, f.owner)).json()).toMatchObject([
    {
      cards: [
        { id: "P1", value: { optionId: "O" } },
        { id: "P2", value: null },
      ],
    },
  ]);
});

it("repairs other confirmed submissions even if the first repair batch fails", async () => {
  const f = await network();
  f.faults.queue = true;
  for (const title of ["One", "Two"]) {
    f.faults.afterCommit = 2;
    expect((await f.request("/issues", { title, body: "Start" }, f.member)).ok).toBe(true);
  }
  f.faults.queue = false;
  f.faults.failBatch = true;
  await expect(worker.scheduled({}, f.bindings)).rejects.toThrow();
  expect(f.jobs.map((j) => j.node)).toEqual(["I_2"]);
  expect(await (await f.request("/issues/2", undefined, f.member)).json()).toMatchObject({
    canEdit: true,
  });
  await worker.scheduled({}, f.bindings);
  expect(f.jobs.map((j) => j.node)).toEqual(["I_2", "I_1"]);
});

it("commits Assignments atomically with outbox, preserves verbatim Markdown, and falls back to Queue on edit outbox failure", async () => {
  const f = await network();
  const { id } = await (await f.request("/me", undefined, f.member)).json<{ id: string }>();
  const indented = "    const x = 1;\n";
  expect((await f.request("/issues", { title: "Code", body: indented }, f.owner)).status).toBe(200);
  expect(f.issues[0].body).toBe(indented);

  f.faults.failBatch = true;
  expect((await f.request("/issues/1", { action: "assign", assigned: [id] }, f.owner)).status).toBe(
    500,
  );
  expect(await (await f.request("/issues/1", undefined, f.owner)).json()).toMatchObject({
    assignees: [],
  });
  expect((await f.request("/issues/1", { action: "assign", assigned: [id] }, f.owner)).status).toBe(
    200,
  );
  expect(f.jobs.at(-1)).toMatchObject({ reason: "assign", targets: [id] });

  f.faults.afterCommit = 2;
  expect(
    (await f.request("/issues/1", { action: "edit", body: "Updated body" }, f.owner)).status,
  ).toBe(200);
  expect(f.jobs.at(-1)).toMatchObject({ reason: "edit", node: "I_1" });
});

it("cleans up D1 sidecars, cascaded assignments, and unread rows after Portal-initiated delete without failing on D1 errors", async () => {
  const f = await network();
  const { id: memberId } = await (await f.request("/me", undefined, f.member)).json<{
    id: string;
  }>();
  expect(
    (await f.request("/issues", { title: "Cleanup", body: "Root", assigned: [memberId] }, f.owner))
      .status,
  ).toBe(200);
  expect(
    (await f.request("/issues/1", { action: "comment", body: "First comment" }, f.member)).status,
  ).toBe(200);
  expect(
    (await f.request("/issues/1", { action: "comment", body: "Second comment" }, f.member)).status,
  ).toBe(200);
  await f.bindings.DB.prepare("INSERT OR IGNORE INTO unread VALUES(?,?)")
    .bind(memberId, "I_1")
    .run();

  // Deleting one comment removes only its sidecar and keeps root sidecar, assignments, and unread intact.
  expect((await f.request("/issues/1", { action: "delete", node: "C_1" }, f.member)).status).toBe(
    200,
  );
  const afterComment = await f.bindings.DB.prepare(
    "SELECT node FROM sidecars WHERE root='I_1' ORDER BY node",
  ).all<{ node: string }>();
  expect(afterComment.results.map((r) => r.node)).toEqual(["C_2", "I_1"]);
  expect(
    (await f.bindings.DB.prepare("SELECT member FROM assignments WHERE node='I_1'").all()).results,
  ).toHaveLength(1);
  expect(
    (await f.bindings.DB.prepare("SELECT root FROM unread WHERE root='I_1'").all()).results,
  ).toHaveLength(1);

  // Deleting the Root Thread removes all sidecars for that root, cascades assignments, and deletes unread.
  expect((await f.request("/issues/1", { action: "delete" }, f.owner)).status).toBe(200);
  expect(
    (await f.bindings.DB.prepare("SELECT node FROM sidecars WHERE root='I_1'").all()).results,
  ).toHaveLength(0);
  expect(
    (await f.bindings.DB.prepare("SELECT member FROM assignments WHERE node='I_1'").all()).results,
  ).toHaveLength(0);
  expect(
    (await f.bindings.DB.prepare("SELECT root FROM unread WHERE root='I_1'").all()).results,
  ).toHaveLength(0);

  // A D1 error during post-delete cleanup never turns a confirmed GitHub deletion into an error.
  const secondRes = await f.request("/issues", { title: "Resilient", body: "Root" }, f.owner);
  expect(secondRes.status).toBe(200);
  const { number: secondNumber } = await secondRes.json<{ number: number }>();
  f.faults.failBatch = true;
  expect((await f.request(`/issues/${secondNumber}`, { action: "delete" }, f.owner)).status).toBe(
    200,
  );
  expect(f.issues).toHaveLength(0);
});

it("cleans up nested discussion reply sidecars when deleting a parent comment", async () => {
  const f = await network();
  const created = await f.request(
    "/discussions",
    { title: "Thread", body: "Opening", category: "general" },
    f.owner,
  );
  expect(created.status).toBe(200);
  const { id: rootId, number } = await created.json<{ id: string; number: number }>();

  const parentComment = await (
    await f.request(`/discussions/${number}`, { action: "comment", body: "Parent" }, f.member)
  ).json<{ id: string }>();
  const siblingComment = await (
    await f.request(`/discussions/${number}`, { action: "comment", body: "Sibling" }, f.owner)
  ).json<{ id: string }>();
  const reply = await (
    await f.request(
      `/discussions/${number}`,
      { action: "comment", node: parentComment.id, body: "Nested reply" },
      f.owner,
    )
  ).json<{ id: string }>();

  const before = await f.bindings.DB.prepare("SELECT node FROM sidecars WHERE root=? ORDER BY node")
    .bind(rootId)
    .all<{ node: string }>();
  expect(before.results.map((r) => r.node)).toEqual(
    [rootId, parentComment.id, siblingComment.id, reply.id].sort(),
  );

  expect(
    (
      await f.request(
        `/discussions/${number}`,
        { action: "delete", node: parentComment.id },
        f.owner,
      )
    ).status,
  ).toBe(200);

  const after = await f.bindings.DB.prepare("SELECT node FROM sidecars WHERE root=? ORDER BY node")
    .bind(rootId)
    .all<{ node: string }>();
  expect(after.results.map((r) => r.node)).toEqual([rootId, siblingComment.id].sort());
});
