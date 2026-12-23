import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { storage } from "./storage.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function library() {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await storage();
  const list = async () => (await f.request("/files", undefined, f.owner)).json();
  const reconcile = async (seconds = 3601) => {
    vi.setSystemTime(Date.now() + seconds * 1000);
    await worker.scheduled({}, f.bindings);
  };
  return { ...f, list, reconcile };
}
it("finds a completed upload by private identity when D1 fails after the final chunk", async () => {
  const f = await library();
  const { id, finish } = await f.begin();
  f.faults.afterCommit = 1;
  expect(await (await finish()).json()).toMatchObject({ id, offset: 262145 });
  expect(await f.list()).toMatchObject({ assets: [] });
  expect(await (await f.request("/uploads/" + id, {}, f.member)).json()).toMatchObject({
    offset: 262145,
  });
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "active" }] });
  expect(f.drive.lookups).toContain(id);
  expect(f.drive.files.size).toBe(1);
});
it("checks live Drive state before expiring uploads and starts grace for recovered files", async () => {
  const f = await library();
  const lost = await f.begin();
  const incomplete = await f.begin();
  f.drive.controls.drop = true;
  expect((await lost.finish()).ok).toBe(false);
  await f.reconcile(604801);
  expect(f.drive.lookups).toEqual(expect.arrayContaining([lost.id, incomplete.id]));
  expect(await f.list()).toMatchObject({ assets: [{ id: lost.id, status: "active" }] });
  expect((await incomplete.finish()).status).toBe(404);
  await f.reconcile(86401);
  expect(await f.list()).toMatchObject({ assets: [{ id: lost.id, status: "trashed" }] });
});

it("reserves Folder requests, releases rejection and recovers the same Folder on retry", async () => {
  const f = await library();
  const requestId = crypto.randomUUID();
  const create = (name = "Art") => f.request("/folders", { name, requestId }, f.member);
  f.drive.controls.reject = 403;
  expect((await create()).status).toBe(429);
  f.faults.afterCommit = 1;
  const first = await create();
  expect(first.status).toBe(200);
  const result = await first.json<{ id: string }>();
  expect(await f.list()).toMatchObject({ folders: [] });
  expect((await create("Changed")).status).toBe(409);
  expect(await (await create()).json()).toEqual(result);
  expect(await (await create()).json()).toEqual(result);
  expect(await f.list()).toMatchObject({ folders: [{ ...result, name: "Art" }] });
  expect(f.drive.lookups).toContain(result.id);
  expect(f.drive.files.size).toBe(1);
});
it("reconciles lost Folder responses without creating another Folder", async () => {
  const f = await library();
  const requestId = crypto.randomUUID();
  const create = () => f.request("/folders", { name: "Art", requestId }, f.member);
  f.drive.controls.drop = true;
  expect((await create()).ok).toBe(false);
  await f.reconcile();
  const result = await (await create()).json();
  expect(await f.list()).toMatchObject({ folders: [result] });
  expect(f.drive.files.size).toBe(1);
});

it("serializes moves, releases rejected writes and recovers both directions from Drive parents", async () => {
  const f = await library();
  const id = await f.upload();
  const art = await (await f.request("/folders", { name: "Art" }, f.member)).json<{ id: string }>();
  const move = (folder: string | null) => f.request("/assets/" + id, { folder }, f.member);
  f.drive.controls.reject = 400;
  expect((await move(art.id)).status).toBe(502);
  f.faults.afterCommit = 1;
  expect((await move(art.id)).status).toBe(200);
  expect((await move("root")).status).toBe(409);
  await f.reconcile();
  expect(await f.list()).toMatchObject({ assets: [{ id, folder_id: art.id }] });
  f.drive.controls.drop = true;
  expect((await move("root")).ok).toBe(false);
  expect((await move(null)).status).toBe(409);
  await f.reconcile();
  expect(await f.list()).toMatchObject({ assets: [{ id, folder_id: "root" }] });
  expect((await move(null)).status).toBe(200);
  expect(await f.list()).toMatchObject({ assets: [{ id, folder_id: null }] });
});
it("recovers interrupted trash and restore and blocks concurrent purge", async () => {
  const f = await library();
  const id = await f.upload();
  const change = (purge = false) => f.request("/assets/" + id, { folder: "root", purge }, f.owner);
  f.faults.afterCommit = 1;
  await f.reconcile(86401);
  expect((await change()).status).toBe(409);
  await f.reconcile();
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "trashed" }] });
  f.faults.afterCommit = 1;
  expect((await change()).status).toBe(200);
  expect((await change(true)).status).toBe(409);
  await f.reconcile();
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "active", folder_id: "root" }] });
});
it("reverts an ambiguous purge of a surviving file and confirms a permanent deletion by 404", async () => {
  const f = await library();
  const id = await f.upload();
  const purge = () => f.request("/assets/" + id, { folder: null, purge: true }, f.owner);
  await f.reconcile(86401);
  f.drive.controls.reject = 503;
  expect((await purge()).ok).toBe(false);
  expect((await purge()).status).toBe(409);
  await f.reconcile();
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "trashed" }] });
  f.faults.afterCommit = 1;
  expect((await purge()).status).toBe(200);
  expect((await purge()).status).toBe(409);
  await f.reconcile();
  expect((await purge()).status).toBe(404);
  expect(await f.list()).toMatchObject({ assets: [] });
  expect(f.drive.files.size).toBe(0);
});

it("keeps an inaccessible move locked without blocking other Drive and Contribution repairs", async () => {
  const f = await library();
  const id = await f.upload();
  const { id: folder } = await (await f.request("/folders", { name: "Art" }, f.member)).json<{
    id: string;
  }>();
  f.faults.afterCommit = 1;
  const move = () => f.request("/assets/" + id, { folder }, f.member);
  expect((await move()).status).toBe(200);
  const file = Array.from(f.drive.files.values()).find(
    (file) => file.appProperties.portalId === id,
  );
  if (!file) throw Error("Missing file");
  f.drive.files.delete(file.id);
  const orphan = await f.upload();
  const pending = await f.begin();
  f.faults.afterCommit = 1;
  expect((await pending.finish()).ok).toBe(true);
  f.faults.queue = true;
  expect((await f.request("/issues", { title: "A", body: "Intro" }, f.member)).ok).toBe(true);
  f.faults.queue = false;
  await expect(f.reconcile(86401)).rejects.toThrow();
  expect((await move()).status).toBe(409);
  expect(f.jobs).toMatchObject([{ reason: "create", node: "I_1" }]);
  expect(await f.list()).toMatchObject({
    assets: expect.arrayContaining([
      expect.objectContaining({ id: pending.id }),
      expect.objectContaining({ id: orphan, status: "trashed" }),
    ]),
  });
  f.drive.files.set(file.id, file);
  await f.reconcile();
  expect(await f.list()).toMatchObject({
    assets: expect.arrayContaining([expect.objectContaining({ id, folder_id: folder })]),
  });
});

it("does not release another upload's active ticket when probing", async () => {
  const f = await library();
  const { id } = await (
    await f.request("/uploads", { name: "Art", size: 262145, mime: "video/mp4" }, f.member)
  ).json<{ id: string }>();
  const path = "/uploads/" + id;
  const chunk = () =>
    f.raw(path, { "content-range": "bytes 0-262143/262145" }, new Uint8Array(262144));
  let probe = 0,
    competing = 0;
  f.drive.controls.before = async () => {
    f.drive.controls.before = undefined;
    probe = (await f.request(path, {}, f.member)).status;
    competing = (await chunk()).status;
  };
  const response = await chunk();
  expect([probe, competing, response.status]).toEqual([409, 409, 200]);
});

it("resumes immediately after a final chunk fails before commit", async () => {
  const f = await library();
  const pending = await f.begin();
  f.drive.controls.reject = 503;
  expect((await pending.finish()).status).toBe(502);
  expect(await (await f.request("/uploads/" + pending.id, {}, f.member)).json()).toMatchObject({
    offset: 262144,
  });
  expect((await pending.finish()).ok).toBe(true);
  expect(f.drive.files.size).toBe(1);
});

it("settles an initial purge 404 when Drive has already emptied trash", async () => {
  const f = await library();
  const id = await f.upload();
  await f.reconcile(86401);
  f.drive.files.clear();
  const purge = () => f.request("/assets/" + id, { purge: true, folder: null }, f.owner);
  expect((await purge()).status).toBe(200);
  expect((await purge()).status).toBe(404);
  expect(await f.list()).toMatchObject({ assets: [] });
});

it("restores a surviving untrashed file after an ambiguous purge", async () => {
  const f = await library();
  const id = await f.upload();
  await f.reconcile(86401);
  f.drive.controls.reject = 503;
  expect((await f.request("/assets/" + id, { purge: true, folder: null }, f.owner)).ok).toBe(false);
  for (const file of f.drive.files.values()) file.trashed = false;
  await f.reconcile();
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "active", folder_id: null }] });
});

it.each(["trashed", "moved", "wrong type"])(
  "refuses to link a %s upload or Folder on replay or reconciliation",
  async (mode) => {
    const f = await library();
    const pending = await f.begin();
    const requestId = crypto.randomUUID();
    const create = () => f.request("/folders", { name: "Art", requestId }, f.member);
    f.faults.afterCommit = 1;
    await create();
    f.faults.afterCommit = 1;
    await pending.finish();
    expect(f.drive.files.size).toBe(2);
    for (const file of f.drive.files.values()) {
      if (mode === "trashed") file.trashed = true;
      if (mode === "moved") file.parents = ["unknown"];
      if (mode === "wrong type")
        file.mimeType =
          file.appProperties.portalId === pending.id
            ? "application/vnd.google-apps.folder"
            : "image/png";
    }
    expect((await create()).ok).toBe(false);
    expect((await f.request("/uploads/" + pending.id, {}, f.member)).ok).toBe(false);
    await expect(f.reconcile(604801)).rejects.toThrow();
    expect(await f.list()).toMatchObject({ folders: [], assets: [] });
    expect(f.drive.files.size).toBe(2);
  },
);

it("keeps the GC scan revision stable during a label-only retry", async () => {
  const f = await library();
  const id = await f.upload();
  const write = f.handler.write;
  f.handler.write = (q) =>
    q.includes("addLabelsToLabelable") ? { addLabelsToLabelable: null } : write(q);
  await f.request(
    "/discussions",
    { title: "Art", body: "Sketch", category: "general", labels: ["Design"] },
    f.owner,
  );
  f.handler.write = write;
  const github = f.providers.github;
  const fetch = github.fetch;
  github.fetch = async (url, init) => {
    if (String(init?.body).includes("issues(first:")) {
      github.fetch = fetch;
      await worker.queue({ messages: [{ body: f.jobs[0] }] }, f.bindings);
    }
    return fetch(url, init);
  };
  await f.reconcile(86401);
  expect(f.discussions[0].labels.nodes).toMatchObject([{ name: "Design" }]);
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "trashed" }] });
});

it("removes only empty unlinked Portal Folders", async () => {
  const f = await library();
  const { id } = await (await f.request("/folders", { name: "Linked" }, f.owner)).json<{
    id: string;
  }>();
  const [linked] = f.drive.files.values();
  const add = (
    name: string,
    properties: Record<string, string>,
    parent = "root",
    trashed = false,
  ) => {
    f.drive.files.set(name, {
      ...linked,
      trashed,
      id: name,
      name,
      parents: [parent],
      appProperties: properties,
    });
  };
  const orphan = () => ({ portalId: crypto.randomUUID(), portalKind: "folder" });
  add("empty", orphan());
  add("parent", orphan());
  add("child", {}, "parent");
  add("with-trash", orphan());
  add("trashed-child", {}, "with-trash", true);
  add("manual", {});
  add("duplicate", { ...orphan(), portalId: id });
  await f.reconcile();
  expect([...f.drive.files.keys()]).toEqual([
    linked.id,
    "parent",
    "child",
    "with-trash",
    "trashed-child",
    "manual",
    "duplicate",
  ]);
  expect(linked.appProperties).toMatchObject({ portalKind: "folder" });
});

it("rotates past fifty unresolved Folder creations", async () => {
  const f = await library();
  for (let n = 0; n < 50; n++) {
    f.drive.controls.reject = 503;
    await f.request("/folders", { name: "Pending " + n }, f.owner);
  }
  vi.setSystemTime(Date.now() + 1000);
  f.faults.afterCommit = 1;
  await f.request("/folders", { name: "Last" }, f.owner);
  await f.reconcile();
  await f.reconcile();
  expect(await f.list()).toMatchObject({ folders: [{ name: "Last" }] });
}, 30000);

it("rejects a new avatar while the Asset is being trashed", async () => {
  const f = await library();
  const id = await f.upload(undefined, { name: "Avatar", mime: "image/png" });
  let status = 0;
  f.drive.controls.before = async () => {
    status = (await f.request("/avatar", { id }, f.member)).status;
  };
  await f.reconcile(86401);
  expect(status).toBe(400);
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "trashed" }] });
});

it("keeps a visible final chunk reserved until its PUT returns", async () => {
  const f = await library();
  const pending = await f.begin();
  const original = f.drive.fetch;
  let status = 0;
  f.drive.fetch = async (url, init) => {
    const response = await original(url, init);
    if (init?.method === "PUT" && response.ok) {
      status = (await f.request("/uploads/" + pending.id, {}, f.member)).status;
    }
    return response;
  };
  expect((await pending.finish()).ok).toBe(true);
  expect(status).toBe(409);
});

it("checks avatar eligibility at the write even when collection wins the race", async () => {
  const f = await library();
  const id = await f.upload(undefined, { name: "Avatar", mime: "image/png" });
  f.faults.beforeWrite = () => f.reconcile(86401);
  expect((await f.request("/avatar", { id }, f.member)).status).toBe(400);
  expect(await f.list()).toMatchObject({ assets: [{ id, status: "trashed" }] });
});
