import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { bounded } from "./bounded.ts";
import { Refusal, requireThat, transact } from "./database.ts";
import { request as driveRequest, thumbnail } from "./google.ts";
import { resolveHandle } from "./handles.ts";
import { mediaType } from "./media-type.ts";
import { opaque } from "./secrets.ts";

export async function mediaCode(env: Env, session: string) {
  return transact(env, async (tx) => {
    await actor(tx, session);
    const code = opaque();
    tx.put("grant", { id: code, session, expires: tx.now + 60000 });
    return { code, origin: env.MEDIA_ORIGIN };
  });
}

async function exchange(env: Env, request: Request, headers: Headers) {
  requireThat(
    request.method === "POST" && request.headers.get("origin") === env.ORIGIN,
    "请从 HQ 打开。",
    403,
  );
  const code = new TextDecoder().decode(await bounded(request, 64));
  requireThat(code.length === 36);
  const value = await transact(env, async (tx) => {
    const grant = await tx.get("grant", code);
    requireThat(grant && grant.expires > tx.now);
    await actor(tx, grant.session);
    tx.forget("grant", code);
    const id = opaque();
    tx.put("media", { id, session: grant.session, expires: tx.now + 86400000 });
    return id;
  });
  headers.set(
    "Set-Cookie",
    `__Host-media=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`,
  );
  return new Response(null, { status: 204, headers });
}

export async function media(env: Env, request: Request) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-site",
    "Access-Control-Allow-Origin": env.ORIGIN,
    "Access-Control-Allow-Credentials": "true",
  });
  try {
    const url = new URL(request.url);
    if (url.pathname === "/exchange") return await exchange(env, request, headers);
    if (
      request.method === "GET" &&
      (url.pathname === "/pdf.html" || url.pathname.startsWith("/assets/"))
    ) {
      const file = await env.ASSETS.fetch(env.ORIGIN + url.pathname);
      headers.set("Content-Type", file.headers.get("Content-Type") ?? "application/octet-stream");
      if (url.pathname === "/pdf.html") {
        headers.set(
          "Content-Security-Policy",
          `sandbox allow-scripts; default-src 'none'; script-src ${env.MEDIA_ORIGIN}/assets/; style-src 'unsafe-inline'; font-src blob: data:; frame-ancestors ${env.ORIGIN}`,
        );
      } else {
        headers.set("Access-Control-Allow-Origin", "*");
        headers.delete("Access-Control-Allow-Credentials");
        headers.set("Cross-Origin-Resource-Policy", "cross-origin");
      }
      return new Response(file.body, { status: file.status, headers });
    }
    const match = /^\/m\/([a-f0-9-]+)$/.exec(url.pathname);
    requireThat(match && (request.method === "GET" || request.method === "HEAD"));
    return await download(env, request, headers, match[1]);
  } catch (error) {
    if (!(error instanceof Refusal)) console.error("Unexpected failure serving HQ media.");
    return new Response(null, { status: error instanceof Refusal ? error.status : 503, headers });
  }
}

async function permit(env: Env, cookie: string, id: string) {
  return transact(env, async (tx) => {
    const media = await tx.get("media", cookie);
    requireThat(media && media.expires > tx.now, "请重新登录。", 401);
    const me = await actor(tx, media.session);
    return resolveHandle(tx, me, id);
  });
}

async function smallPreview(
  env: Env,
  request: Request,
  headers: Headers,
  cookie: string,
  id: string,
  physical: string,
) {
  const preview = await thumbnail(env, physical).catch(() => undefined);
  const buffer = preview && (await bounded(preview, 2 * 1024 * 1024).catch(() => undefined));
  if (buffer) {
    const mime = mediaType(new Uint8Array(buffer));
    if (mime.startsWith("image/")) {
      await permit(env, cookie, id);
      headers.set("Content-Type", mime);
      return new Response(request.method === "HEAD" ? null : buffer, { headers });
    }
  }
}

async function download(env: Env, request: Request, headers: Headers, id: string) {
  const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-media=([^;]+)/)?.[1] ?? "";
  const asset = await permit(env, cookie, id);
  if (new URL(request.url).searchParams.has("thumb")) {
    const preview = await smallPreview(env, request, headers, cookie, id, asset.physical);
    if (preview) return preview;
    requireThat(asset.bytes <= 2 * 1024 * 1024 && asset.mime.startsWith("image/"));
  }
  const range = request.headers.get("range");
  requireThat(!range || /^bytes=(?:\d+-\d*|-\d+)$/.test(range), "请求的范围有误。", 416);
  const result = await driveRequest(env, `files/${encodeURIComponent(asset.physical)}?alt=media`, {
    headers: range ? { Range: range } : {},
  });
  const latest = await permit(env, cookie, id);
  requireThat(latest.physical === asset.physical);
  if (result.status === 416) headers.set("Content-Range", `bytes */${asset.bytes}`);
  requireThat(
    result.status === 200 || result.status === 206,
    "暂时无法下载，请稍后重试。",
    result.status === 416 ? 416 : 503,
  );
  headers.set("Accept-Ranges", "bytes");
  for (const key of ["Content-Range", "Content-Length"]) {
    const value = result.headers.get(key);
    if (value) headers.set(key, value);
  }
  const inline =
    !new URL(request.url).searchParams.has("download") &&
    (latest.mime.startsWith("image/") || latest.mime === "application/pdf");
  headers.set("Content-Type", inline ? latest.mime : "application/octet-stream");
  const safe = encodeURIComponent(latest.name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  );
  headers.set(
    "Content-Disposition",
    `${inline ? "inline" : "attachment"}; filename*=UTF-8''${safe}`,
  );
  if (request.method === "HEAD") await result.body?.cancel();
  return new Response(request.method === "HEAD" ? null : result.body, {
    status: result.status,
    headers,
  });
}
