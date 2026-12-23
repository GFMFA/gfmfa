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

it("reserves Folder requests, releases rejection and recovers the same directory on retry", async () => {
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
it("reconciles lost Folder responses without creating another directory", async () => {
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
  const pending = await f.begin();
  f.faults.afterCommit = 1;
  expect((await pending.finish()).ok).toBe(true);
  f.faults.queue = true;
  expect((await f.request("/issues", { title: "A", body: "Intro" }, f.member)).ok).toBe(true);
  f.faults.queue = false;
  await expect(f.reconcile()).rejects.toThrow();
  expect((await move()).status).toBe(409);
  expect(f.jobs).toMatchObject([{ reason: "create", node: "I_1" }]);
  expect(await f.list()).toMatchObject({ assets: [{ id: pending.id }] });
  f.drive.files.set(file.id, file);
  await f.reconcile();
  expect(await f.list()).toMatchObject({
    assets: expect.arrayContaining([expect.objectContaining({ id, folder_id: folder })]),
  });
});
