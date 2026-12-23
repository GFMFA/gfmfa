import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { network } from "./network.ts";

afterEach(() => vi.unstubAllGlobals());

it.each(["direct", "proxied"])(
  "confirms and replays a %s discussion despite Sidecar failure",
  async (mode) => {
    const f = await network();
    if (mode === "direct") await f.connect();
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
    expect(f.writes[0].auth).toBe(mode === "direct" ? "Bearer ghu_writer" : "Bearer ghs_app");
    f.discussions[0].body = "Changed on GitHub";
    await worker.queue({ messages: f.jobs.map((body) => ({ body })) }, f.bindings);
    expect(
      (await f.request("/discussions/1", { action: "edit", body: "More" }, f.member)).status,
    ).toBe(200);
  },
);

for (const kind of ["issues", "discussions"] as const) {
  it.each(["direct", "proxied"])(
    "repairs a %s " + kind + " comment from the scheduled receipt without trusting headers",
    async (mode) => {
      const f = await network();
      await f.request("/" + kind, { title: "Walk", body: "Intro", category: "general" }, f.owner);
      if (mode === "direct") await f.connect();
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
      expect(f.writes.at(-1)?.auth).toBe(
        mode === "direct" ? "Bearer ghu_writer" : "Bearer ghs_app",
      );
      comments[0].body = f[kind][0].body;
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
    },
  );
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
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  expect(f.discussions[0].labels.nodes).toMatchObject([{ name: "Design" }]);
  f.discussions[0].labels.nodes = [];
  await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
  await worker.scheduled({}, f.bindings);
  expect((await submit()).status).toBe(200);
  expect(f.discussions).toHaveLength(1);
  expect(f.discussions[0].labels.nodes).toEqual([]);
});

it("blocks conflicting edits until a committed assignment is repaired and never replays stale assignments", async () => {
  const f = await network();
  const { id } = await (await f.request("/me", undefined, f.member)).json<{ id: string }>();
  await f.request("/issues", { title: "A", body: "Start" }, f.owner);
  const assign = (assigned: string[]) =>
    f.request("/issues/1", { action: "assign", assigned }, f.owner);
  const read = async () => (await f.request("/issues/1", undefined, f.owner)).json();
  f.faults.afterCommit = 2;
  f.faults.queue = true;
  expect((await assign([id])).status).toBe(200);
  expect((await f.request("/issues/1", { action: "edit", body: "Conflict" }, f.owner)).status).toBe(
    409,
  );
  f.faults.queue = false;
  await worker.scheduled({}, f.bindings);
  expect(await read()).toMatchObject({ assignees: [{ id }] });
  const old = f.jobs.at(-1);
  expect(old).toMatchObject({ reason: "assign", targets: [id] });
  f.faults.afterCommit = 1;
  expect((await assign([])).status).toBe(200);
  await worker.queue(
    {
      messages: f.jobs
        .slice(1)
        .reverse()
        .map((body) => ({ body })),
    },
    f.bindings,
  );
  expect(await read()).toMatchObject({ assignees: [] });
});

it("queues edit, state and board notifications after an outage without repeating GitHub mutations", async () => {
  const f = await network();
  await f.request("/issues", { title: "A", body: "Start" }, f.owner);
  f.faults.queue = true;
  for (const body of [
    { action: "edit", body: "Revised" },
    { action: "state", state: "CLOSED" },
  ])
    expect((await f.request("/issues/1", body, f.owner)).status).toBe(200);
  expect(
    (await f.request("/status/1", { project: 1, item: "P1", option: "O" }, f.owner)).status,
  ).toBe(200);
  expect(f.jobs).toHaveLength(1);
  f.faults.queue = false;
  await worker.scheduled({}, f.bindings);
  await worker.scheduled({}, f.bindings);
  expect(f.jobs.map((j) => j.reason)).toEqual(["create", "edit", "state", "state"]);
  expect(f.writes).toHaveLength(4);
  expect(f.issues[0]).toMatchObject({ state: "CLOSED", body: expect.stringContaining("Revised") });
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
