import { expect } from "vitest";
import worker from "../src/worker.ts";
import { network } from "./network.ts";

export async function storage() {
  const f = await network();
  const { drive } = f.providers;
  const raw = (path: string, headers: Record<string, string>, body?: Uint8Array<ArrayBuffer>) =>
    worker.fetch(
      new Request(f.bindings.ORIGIN + path, {
        headers: {
          cookie: f.member,
          origin: f.bindings.ORIGIN,
          "content-length": String(body?.length ?? 0),
          ...headers,
        },
        body,
        method: body ? "PUT" : "GET",
      }),
      f.bindings,
    );

  const begin = async (file = { name: "clip.mp4", mime: "video/mp4" }, cookie = f.member) => {
    const result = await f.request("/uploads", { ...file, size: 262145 }, cookie);
    expect(result.status).toBe(200);
    const payload = await result.json<Record<string, unknown>>();
    expect(Object.keys(payload)).toEqual(["id"]);
    const id = String(payload.id);
    const body = new Uint8Array(262145);
    body.set(new TextEncoder().encode("abc"), 0);
    const part = (start: number, end: number) =>
      worker.fetch(
        new Request(f.bindings.ORIGIN + `/uploads/${id}`, {
          method: "PUT",
          headers: {
            cookie,
            origin: f.bindings.ORIGIN,
            "content-length": String(end - start + 1),
            "content-range": `bytes ${start}-${end}/262145`,
          },
          body: body.slice(start, end + 1),
        }),
        f.bindings,
      );
    const progress = await part(0, 262143);
    expect(await progress.json()).toMatchObject({ offset: 262144 });
    return { id, finish: () => part(262144, 262144) };
  };

  const upload = async (...args: Parameters<typeof begin>) => {
    const { id, finish } = await begin(...args);
    expect((await finish()).ok).toBe(true);
    return id;
  };

  return { ...f, drive, begin, upload, writes: drive.writes, raw };
}
