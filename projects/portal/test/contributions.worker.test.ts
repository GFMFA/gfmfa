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

it.each(["edit", "assign", "state", "lost receipt"])(
  "releases an unresolved %s after a fresh scan without unlocking creations",
  async (mode) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const f = await network();
      await f.request("/issues", { title: "First", body: "Original" }, f.owner);
      const edit = () => f.request("/issues/1", { action: "edit", body: "Next" }, f.owner);
      const write = f.handler.write;
      f.handler.write = (q) => {
        write(q);
        throw Error("Dropped response");
      };
      const create = () =>
        f.request("/issues", { title: "Second", body: "New", requestId: key }, f.owner);
      const key = crypto.randomUUID();
      expect((await create()).ok).toBe(false);
      if (mode === "lost receipt") {
        f.handler.write = write;
        f.faults.afterCommit = 1;
        f.faults.queue = true;
        expect(await (await edit()).json()).toMatchObject({ recoveryRequired: true });
      } else
        expect(
          (
            await f.request(
              "/issues/1",
              { action: mode, body: "Changed", state: "CLOSED", assigned: [] },
              f.owner,
            )
          ).ok,
        ).toBe(false);
      f.handler.write = write;
      f.faults.queue = false;
      await worker.scheduled({}, f.bindings);
      expect((await edit()).status).toBe(409);
      vi.setSystemTime(Date.now() + 3601000);
      await worker.scheduled({}, f.bindings);
      expect((await edit()).status).toBe(200);
      expect((await create()).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("rejects an assignment holding the body from before a concurrent edit", async () => {
  const f = await network();
  await f.request("/issues", { title: "First", body: "Original" }, f.owner);
  await f.connect();
  const { id } = await (await f.request("/me", undefined, f.member)).json<{ id: string }>();
  const extra = f.handler.extra;
  f.handler.extra = async (url, init) => {
    if (url.endsWith("/writer/permission")) {
      expect(
        (await f.request("/issues/1", { action: "edit", body: "New body" }, f.owner)).status,
      ).toBe(200);
    }
    return extra(url, init);
  };
  expect((await f.request("/issues/1", { action: "assign", assigned: [id] }, f.owner)).status).toBe(
    409,
  );
  expect(f.issues[0].body).toContain("New body");
  expect(f.writes).toHaveLength(2);
});

it("retries beyond a full batch of missing label targets", async () => {
  const f = await network();
  const write = f.handler.write;
  f.handler.write = (q) =>
    q.includes("addLabelsToLabelable") ? { addLabelsToLabelable: null } : write(q);
  f.faults.queue = true;
  for (let n = 0; n < 50; n++)
    expect(
      (
        await f.request(
          "/discussions",
          { title: "A", body: "B", category: "general", labels: ["Design"] },
          f.owner,
        )
      ).ok,
    ).toBe(true);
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
