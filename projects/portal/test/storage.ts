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
  const begin = async (folder_id?: string, file = { name: "clip.mp4", mime: "video/mp4" }) => {
    const result = await f.request("/uploads", { folder_id, ...file, size: 262145 }, f.member);
    expect(result.status).toBe(200);
    const { id } = await result.json<{ id: string }>();
    const part = (start: number, end: number) =>
      raw(
        `/uploads/${id}`,
        { "content-range": `bytes ${start}-${end}/262145` },
        new Uint8Array(end - start + 1),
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
