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

it("checks live Drive state before expiring 7-day incomplete uploads and never auto-trashes active Assets", async () => {
  const f = await library();
  const lost = await f.begin();
  const incomplete = await f.begin();
  f.drive.controls.drop = true;
  expect((await lost.finish()).ok).toBe(false);
  await f.reconcile(604801);
  expect(f.drive.lookups).toEqual(expect.arrayContaining([lost.id, incomplete.id]));
  expect(await f.list()).toMatchObject({ assets: [{ id: lost.id, status: "active" }] });
  expect((await incomplete.finish()).status).toBe(404);
  // Active Assets are never automatically trashed or GC'd even after another 30 days.
  await f.reconcile(30 * 86400);
  expect(await f.list()).toMatchObject({ assets: [{ id: lost.id, status: "active" }] });
  expect((await f.raw(`/assets/${lost.id}`, { range: "bytes=1-2" })).status).toBe(206);
});

it("converges an interrupted physical purge forward to purged via idempotent DELETE and 404 confirmation", async () => {
  const f = await library();
  const id = await f.upload();
  const purge = () => f.request(`/assets/${id}/purge`, {}, f.owner);

  f.drive.controls.reject = 503;
  expect((await purge()).ok).toBe(false);
  expect((await purge()).status).toBe(409);
  expect((await f.request(`/assets/${id}`, undefined, f.owner)).status).toBe(404);
  await f.reconcile();
  expect((await purge()).status).toBe(404);
  expect(await f.list()).toMatchObject({ assets: [] });
  expect(f.drive.files.size).toBe(0);

  const second = await f.upload();
  f.faults.afterCommit = 1;
  expect((await f.request(`/assets/${second}/purge`, {}, f.owner)).status).toBe(200);
  expect((await f.request(`/assets/${second}/purge`, {}, f.owner)).status).toBe(409);
  await f.reconcile();
  expect((await f.request(`/assets/${second}/purge`, {}, f.owner)).status).toBe(404);
  expect(await f.list()).toMatchObject({ assets: [] });
  expect(f.drive.files.size).toBe(0);
});

it("settles an initial purge 404 when Drive bytes are already gone", async () => {
  const f = await library();
  const id = await f.upload();
  f.drive.files.clear();
  const purge = () => f.request(`/assets/${id}/purge`, {}, f.owner);
  expect((await purge()).status).toBe(200);
  expect((await purge()).status).toBe(404);
  expect(await f.list()).toMatchObject({ assets: [] });
});

it("does not release another upload's active ticket when probing", async () => {
  const f = await library();
  const { id } = await (
    await f.request("/uploads", { name: "Art", size: 262145, mime: "video/mp4" }, f.member)
  ).json<{ id: string }>();
  const path = "/uploads/" + id;
  const chunk = () =>
    f.raw(path, { "content-range": "bytes 0-262143/262145" }, new Uint8Array(262144));
  let probe = 0;
  let competing = 0;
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

it.each(["trashed", "moved", "wrong type"])(
  "refuses to link a %s upload on replay or reconciliation",
  async (mode) => {
    const f = await library();
    const pending = await f.begin();
    f.faults.afterCommit = 1;
    await pending.finish();
    expect(f.drive.files.size).toBe(1);
    for (const file of f.drive.files.values()) {
      if (mode === "trashed") file.trashed = true;
      if (mode === "moved") file.parents = ["unknown"];
      if (mode === "wrong type") file.mimeType = "application/vnd.google-apps.folder";
    }
    expect((await f.request("/uploads/" + pending.id, {}, f.member)).ok).toBe(false);
    await expect(f.reconcile(604801)).rejects.toThrow();
    expect(await f.list()).toMatchObject({ assets: [] });
    expect(f.drive.files.size).toBe(1);
  },
);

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

it("performs zero GitHub GraphQL scans during scheduled reconciliation", async () => {
  const f = await library();
  await f.upload();
  const reads = vi.spyOn(f.handler, "read");
  await f.reconcile();
  expect(reads).not.toHaveBeenCalled();
});
