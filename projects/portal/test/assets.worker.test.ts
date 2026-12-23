import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { network } from "./network.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});
async function storage() {
  const f = await network();
  const writes: string[] = [];
  const uri = "https://www.googleapis.com/upload/drive/v3/files?upload_id=private";
  f.handler.extra = (url, init) => {
    const headers = new Headers(init.headers);
    if (url === "https://oauth2.googleapis.com/token")
      return Response.json({ access_token: "drive" });
    if (url.includes("uploadType=resumable"))
      return new Response(null, { headers: { Location: uri } });
    if (url === uri) {
      const range = headers.get("content-range") ?? "";
      writes.push(range);
      if (range.includes("0-262143/"))
        return new Response(null, { status: 308, headers: { Range: "bytes=0-262143" } });
      return Response.json({ id: "file" });
    }
    if (url.includes("alt=media")) {
      expect(headers.get("range")).toBe("bytes=1-2");
      return new Response("bc", { status: 206, headers: { "Content-Range": "bytes 1-2/262145" } });
    }
    writes.push(String(init.body));
    return Response.json({ id: "folder" });
  };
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
  const upload = async (folder_id?: string, file = { name: "clip.mp4", mime: "video/mp4" }) => {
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
    expect((await part(262144, 262144)).ok).toBe(true);
    return id;
  };
  return { ...f, upload, writes, raw };
}
it("keeps the Drive session private and serves only the requested bytes to Members", async () => {
  const { upload, writes, request, raw } = await storage();
  const path = `/assets/${await upload()}`;
  expect(writes).toEqual(["bytes 0-262143/262145", "bytes 262144-262144/262145"]);
  expect((await request(path)).status).toBe(401);
  const response = await raw(path, { range: "bytes=1-2" });
  expect(response.status).toBe(206);
  expect(response.headers.get("Content-Range")).toBe("bytes 1-2/262145");
  expect(new TextDecoder().decode(await response.arrayBuffer())).toBe("bc");
});
it("detaches without deleting shared bytes and restricts folder management", async () => {
  const { upload, request, member, owner, writes } = await storage();
  const id = await upload();
  const { id: folder } = await (await request("/folders", { name: "Art" }, owner)).json<{
    id: string;
  }>();
  const place = `/assets/${id}`;
  expect((await request(place, { folder }, member)).ok).toBe(true);
  expect((await request(place, { folder: null }, owner)).ok).toBe(true);
  expect((await request("/avatar", { id }, member)).status).toBe(400);
  expect(writes.join("")).not.toContain("trashed");
  expect(await (await request("/files", undefined, member)).json()).toMatchObject({
    folders: [{ name: "Art" }],
    assets: [{ id, folder_id: null }],
  });
});

import { root } from "./network.ts";

it("re-resolves expired private attachment signatures without exposing bearer credentials", async () => {
  const { member, handler, request } = await storage();
  let n = 0;
  handler.read = () => ({
    repository: {
      issue: {
        ...root,
        bodyHTML: `<img src="https://private-user-images.githubusercontent.com/1/abc.png?jwt=${++n}">`,
      },
    },
  });
  handler.extra = (url, init) => {
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    return url.endsWith("jwt=1")
      ? new Response(null, { status: 403 })
      : new Response("image", { headers: { "Content-Type": "image/png" } });
  };
  const response = await request("/attachments/issues/1/I_1/0", undefined, member);
  expect(response.status).toBe(200);
  expect(n).toBe(2);
});
it("trashes only after a complete pass and grace period, preserving inline links across failures", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { upload, handler, bindings, writes, request, owner } = await storage();
    const id = await upload();
    const link = `${bindings.ORIGIN}/assets/${id}`;
    let body = link;
    let fail = false;
    handler.read = (query) => {
      if (query.includes("discussions(") && fail) throw Error("network failure");
      const pageInfo = { hasNextPage: false };
      return {
        repository: {
          issues: { nodes: [root], pageInfo, totalCount: 1 },
          discussions: { nodes: [], pageInfo, totalCount: 0 },
          issue: { ...root, body },
        },
      };
    };
    const tick = () => vi.setSystemTime(Date.now() + 90000000);
    const run = () => worker.scheduled({}, bindings);
    tick();
    await run();
    body = "gone";
    fail = true;
    tick();
    await expect(run()).rejects.toThrow();
    fail = false;
    await run();
    expect(writes.join("")).not.toContain("trashed");
    tick();
    await run();
    expect(writes.join("")).toContain('"trashed":true');
    expect((await request(`/assets/${id}`, undefined, owner)).status).toBe(404);
  } finally {
    vi.useRealTimers();
  }
});
it("keeps a Member's avatar until deactivation and the end of the orphan grace period", async () => {
  const { upload, request, raw, handler, member, owner, bindings } = await storage();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const empty = { nodes: [], totalCount: 0, pageInfo: {} };
    handler.read = () => ({ repository: { issues: empty, discussions: empty } });
    const id = await upload(undefined, { name: "avatar.png", mime: "image/png" });
    const path = `/assets/${id}`;
    const me = await (await request("/me", undefined, member)).json<{ id: string }>();
    expect((await request("/avatar", { id }, member)).status).toBe(200);
    await worker.scheduled({}, bindings);

    vi.setSystemTime(Date.now() + 90000000);
    await worker.scheduled({}, bindings);
    expect((await raw(path, { range: "bytes=1-2" })).status).toBe(206);

    expect((await request(`/members/${me.id}`, { disable: true }, owner)).status).toBe(200);
    await worker.scheduled({}, bindings);
    const headers = { range: "bytes=1-2", cookie: owner };
    expect((await raw(path, headers)).status).toBe(206);
    vi.setSystemTime(Date.now() + 90000000);
    await worker.scheduled({}, bindings);
    expect((await raw(path, headers)).status).toBe(404);
  } finally {
    vi.useRealTimers();
  }
});
it("shares root Files with other Members and keeps the placement through reconciliation", async () => {
  const { request, login, owner, upload, bindings, handler } = await storage();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const id = await upload("root");
    const invite = await (await request("/invites", { uses: 1, days: 1 }, owner)).json<{
      token: string;
    }>();
    const member = await login("visitor@example.test", invite.token);
    handler.read = () => ({
      repository: {
        issues: { nodes: [], totalCount: 0, pageInfo: {} },
        discussions: { nodes: [], totalCount: 0, pageInfo: {} },
      },
    });
    vi.setSystemTime(Date.now() + 90000000);
    await worker.scheduled({}, bindings);
    expect(await (await request("/files", undefined, member)).json()).toMatchObject({
      assets: [{ id, folder_id: "root" }],
    });
  } finally {
    vi.useRealTimers();
  }
});

import { repo } from "./network.ts";

it("blocks publishing during a Drive trash claim and recovers ambiguous provider outcomes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { upload, request, handler, bindings, member } = await storage();
    const id = await upload();
    const tick = () => vi.setSystemTime(Date.now() + 90000000);
    const entry = () => worker.scheduled({}, bindings);
    const empty = { totalCount: 0, nodes: [], pageInfo: {} };
    handler.read = () => ({ repository: { ...repo, issues: empty, discussions: empty } });
    const previous = handler.extra;
    let status = 0;
    handler.extra = async (url, init) => {
      if (url.endsWith("?fields=trashed")) return Response.json({ trashed: true });
      if (init.method === "PATCH") {
        status = (
          await request(
            "/issues",
            { title: "File", body: `${bindings.ORIGIN}/assets/${id}` },
            member,
          )
        ).status;
        throw Error("Dropped response");
      }
      return previous(url, init);
    };
    tick();
    await expect(entry()).rejects.toThrow();
    expect(status).toBe(409);
    tick();
    await entry();
    expect((await request(`/assets/${id}`, undefined, member)).status).toBe(404);
  } finally {
    vi.useRealTimers();
  }
});
it("supports manual redirect mode without following attachment redirects", async () => {
  const { member, handler, request } = await storage();
  handler.read = () => ({
    repository: {
      issue: {
        ...root,
        bodyHTML:
          '<img src="https://private-user-images.githubusercontent.com/1/abc.png?jwt=test">',
      },
    },
  });
  handler.extra = (url, init) => {
    expect(new Request(url, init).redirect).toBe("manual");
    return new Response(null, { status: 302, headers: { Location: "https://example.test/" } });
  };
  expect((await request("/attachments/issues/1/I_1/0", undefined, member)).status).toBe(502);
});
