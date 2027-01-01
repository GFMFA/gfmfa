import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, type TestContext } from "node:test";
import type { Env } from "../cloudflare.config.ts";
import worker from "../src/index.ts";

// The Google exchanges below use synthetic ids and bytes.
// https://developers.google.com/identity/protocols/oauth2/web-server#offline
// https://developers.google.com/workspace/drive/api/reference/rest/v3/about
// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds
// https://developers.google.com/workspace/drive/api/reference/rest/v3/files
// https://developers.google.com/workspace/drive/api/guides/manage-uploads
export function checksum(data: Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}
export function upload(name: string, data: Uint8Array, space = "commons") {
  return {
    id: crypto.randomUUID(),
    batch: crypto.randomUUID(),
    name,
    space,
    kind: "file" as const,
    bytes: data.length,
    sha256: checksum(data),
  };
}

export function app(env: Env, token: string) {
  const headers = { origin: env.ORIGIN, cookie: `__Host-hq=${token}` };
  return {
    post: (name: string, value: unknown) =>
      worker.fetch(
        new Request(`${env.ORIGIN}/api/${name}`, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(value),
        }),
        env,
      ),
    put: (id: string, range: string, data: Uint8Array) =>
      worker.fetch(
        new Request(`${env.ORIGIN}/upload/${id}`, {
          method: "PUT",
          headers: {
            ...headers,
            "Content-Type": "application/octet-stream",
            "Content-Range": range,
          },
          body: new Uint8Array(data),
        }),
        env,
      ),
  };
}

const base = "https://www.googleapis.com";
export function google(
  t: TestContext,
  options: {
    interrupt?: number;
    rejectChunk?: () => Promise<boolean>;
    lost?: boolean;
    proof?: string;
    full?: boolean;
    thumbnail?: Uint8Array;
    hold?: () => Promise<void>;
    throttle?: boolean;
  } = {},
) {
  let interrupted = false;
  const real = globalThis.fetch;
  const objects = new Map<string, Uint8Array>();
  const sessions = new Map<string, { id: string; data: Uint8Array }>();
  const info = (id: string, data: Uint8Array) => ({
    id,
    size: String(data.length),
    sha256Checksum: checksum(data),
  });
  async function token(request: Request) {
    const form = new URLSearchParams(await request.text());
    if (
      form.get("grant_type") === "refresh_token" &&
      form.get("refresh_token") === "grant-for-test"
    )
      return Response.json({
        access_token: "local-access",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/drive.file",
      });
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }
  async function begin(request: Request) {
    const meta = await request.json<{ id: string; parents: string[] }>();
    if (
      !meta.id.startsWith("provider-") ||
      meta.parents.length !== 1 ||
      meta.parents[0] !== "root-for-test"
    )
      throw new Error("Missing pre-allocated id or dedicated parent");
    if (objects.has(meta.id)) return new Response(null, { status: 409 });
    const location = `${base}/upload/drive/v3/files?uploadType=resumable&upload_id=${crypto.randomUUID()}`;
    sessions.set(location, { id: meta.id, data: new Uint8Array() });
    return new Response(null, { status: 200, headers: { Location: location } });
  }
  async function relay(request: Request, session: { id: string; data: Uint8Array }) {
    if (options.lost && objects.has(session.id)) return new Response(null, { status: 404 });
    const body = new Uint8Array(await request.arrayBuffer());
    const range = request.headers.get("Content-Range");
    const incomplete = () =>
      new Response(null, {
        status: 308,
        headers: session.data.length ? { Range: `bytes=0-${session.data.length - 1}` } : {},
      });
    if (range?.startsWith("bytes */") && !body.length) return incomplete();
    const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? "");
    if (
      !parts ||
      Number(parts[1]) !== session.data.length ||
      body.length !== Number(parts[2]) - Number(parts[1]) + 1
    )
      throw new Error("Invalid relay range");
    if (await options.rejectChunk?.()) return new Response(null, { status: 503 });
    if (!interrupted && options.interrupt !== undefined) {
      interrupted = true;
      session.data = body.slice(0, options.interrupt);
      return new Response(null, { status: 503 });
    }
    const accepted = new Uint8Array(body.length + session.data.length);
    accepted.set(session.data);
    accepted.set(body, session.data.length);
    session.data = accepted;
    if (accepted.length < Number(parts[3])) return incomplete();
    objects.set(session.id, accepted);
    if (options.lost) return new Response(null, { status: 503 });
    return Response.json(info(session.id, accepted), { status: 201 });
  }
  async function remove(id: string) {
    if (options.throttle)
      return Response.json(
        { error: { code: 429, errors: [{ reason: "rateLimitExceeded" }] } },
        { status: 429 },
      );
    const success = objects.delete(id);
    if (options.hold) await options.hold();
    return success
      ? Response.json({})
      : Response.json({ error: { code: 404, errors: [{ reason: "notFound" }] } }, { status: 404 });
  }
  function bytes(request: Request, stored: Uint8Array) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "");
    if (!range)
      return new Response(new Uint8Array(stored), {
        headers: { "Content-Type": "application/octet-stream" },
      });
    const first = Number(range[1]);
    const last = Math.min(stored.length - 1, range[2] ? Number(range[2]) : stored.length - 1);
    if (first > last)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${stored.length}` },
      });
    return new Response(new Uint8Array(stored.slice(first, last + 1)), {
      status: 206,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Range": `bytes ${first}-${last}/${stored.length}`,
      },
    });
  }
  function read(request: Request, url: URL, id: string, stored: Uint8Array) {
    // https://developers.google.com/workspace/drive/api/guides/manage-downloads
    // https://www.rfc-editor.org/rfc/rfc9110.html#name-206-partial-content
    if (url.searchParams.get("alt") === "media") {
      return bytes(request, stored);
    }
    if (url.searchParams.get("fields")?.includes("thumbnailLink"))
      return Response.json(options.thumbnail ? { thumbnailLink: `${base}/private-thumb` } : {});
    const metadata = info(id, stored);
    if (options.proof === "size") return Response.json({ ...metadata, size: "4" });
    if (options.proof === "digest")
      return Response.json({ ...metadata, sha256Checksum: checksum(new Uint8Array([9])) });
    if (options.proof === "missing") return Response.json({ id, size: metadata.size });
    return Response.json(metadata);
  }
  function metadata(url: URL, request: Request) {
    if (url.pathname === "/drive/v3/about")
      return Response.json({
        maxUploadSize: "5497558138880",
        storageQuota: { limit: "16106127360", usage: options.full ? "16106127360" : "8192" },
      });
    if (url.pathname === "/drive/v3/files/root-for-test")
      return Response.json({
        id: "root-for-test",
        mimeType: "application/vnd.google-apps.folder",
        capabilities: { canAddChildren: true },
        trashed: false,
      });
    if (options.full && url.pathname === "/upload/drive/v3/files") {
      return Response.json(
        { error: { code: 403, errors: [{ domain: "global", reason: "storageQuotaExceeded" }] } },
        { status: 403 },
      );
    }
    if (url.pathname === "/drive/v3/files/generateIds")
      return Response.json({
        ids: [`provider-${crypto.randomUUID()}`],
        space: "drive",
        kind: "drive#generatedIds",
      });
    if (
      url.pathname === "/upload/drive/v3/files" &&
      request.method === "POST" &&
      url.searchParams.get("uploadType") === "resumable"
    ) {
      return begin(request);
    }
  }
  function fileEndpoint(request: Request, url: URL) {
    if (!url.pathname.startsWith("/drive/v3/files/")) return undefined;
    const id = url.pathname.split("/").at(-1) ?? "";
    if (request.method === "DELETE") return remove(id);
    if (request.method !== "GET") return undefined;
    const stored = objects.get(id);
    if (stored) return read(request, url, id, stored);
    return Response.json(
      { error: { code: 404, errors: [{ reason: "notFound" }] } },
      { status: 404 },
    );
  }
  // Keep the provider alive through the browser teardown registered by visit().
  const provider = mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return real(input, init);
      if (url.href === "https://oauth2.googleapis.com/token") return token(request);
      if (url.origin !== base || request.headers.get("Authorization") !== "Bearer local-access")
        throw new Error("Unexpected Drive destination or credentials");
      const response = metadata(url, request);
      if (response) return response;
      const session = sessions.get(url.href);
      if (session && request.method === "PUT") return relay(request, session);
      if (options.thumbnail && url.pathname === "/private-thumb")
        return new Response(new Uint8Array(options.thumbnail), {
          headers: { "Content-Type": "image/png" },
        });
      const fileRes = fileEndpoint(request, url);
      if (fileRes) return fileRes;
      throw new Error(`Undocumented exchange: ${request.method} ${url.pathname}`);
    },
  );
  t.after(() => provider.mock.restore());
  return { objects };
}

export async function sendUpload(
  env: Env,
  token: string,
  name: string,
  data: Uint8Array,
  opts: {
    space?: string;
    kind?: "file" | "attachment" | "avatar";
    post?: string;
    parent?: string;
  } = {},
) {
  const client = app(env, token);
  const file = { ...upload(name, data, opts.space), ...opts, kind: opts.kind ?? "file" };
  const init = await client.post("begin", file);
  if (!init.ok) throw new Error(await init.text());
  const result = await client.put(file.id, `bytes 0-${data.length - 1}/${data.length}`, data);
  if (!result.ok) throw new Error(await result.text());
  const body = await result.json<{ handle: string; file: string }>();
  assert.ok(body.handle);
  return body;
}

export function stored(env: Env, token: string, name: string, data: Uint8Array, space = "commons") {
  return sendUpload(env, token, name, data, { space, kind: "file" });
}

export async function exchange(env: Env, token: string) {
  const { code, origin } = await (await app(env, token).post("mediaCode", {})).json<{
    code: string;
    origin: string;
  }>();
  const response = await worker.fetch(
    new Request(`${origin}/exchange`, {
      method: "POST",
      headers: { origin: env.ORIGIN },
      body: code,
    }),
    env,
  );
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("No media cookie");
  return { origin, cookie };
}
// A complete 1 x 1 PNG, including the PNG signature and IEND.
export const png = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
