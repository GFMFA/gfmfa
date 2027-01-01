import type { Env } from "../cloudflare.config.ts";
import { Refusal, requireThat } from "./database.ts";
import { mediaType } from "./media-type.ts";

export async function bounded(source: Response | Request, limit: number) {
  const reader = source.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  // Upload chunks have an expected length. A thumbnail has only a maximum.
  let bytes = new Uint8Array(source instanceof Request ? limit : 0);
  let offset = 0;
  while (true) {
    let { value, done } = await reader.read();
    if (done) break;
    const next = offset + value.byteLength;
    if (next > limit) {
      await reader.cancel();
      throw new Refusal("数据超出长度限制，请重新选择。", 413);
    }
    if (next > bytes.byteLength) {
      const grown = new Uint8Array(Math.min(limit, Math.max(next, bytes.byteLength * 2)));
      grown.set(bytes);
      bytes = grown;
    }
    bytes.set(value, offset);
    offset = next;
    // A tiny view can otherwise pin its entire backing buffer across the next await.
    value = undefined;
  }
  return offset === bytes.byteLength ? bytes.buffer : bytes.buffer.slice(0, offset);
}

const base = "https://www.googleapis.com/drive/v3/";
const grants = new WeakMap<Env, { value: string; expires: number }>();

async function accessToken(env: Env) {
  const valid = grants.get(env);
  if (valid && valid.expires > Date.now()) return valid.value;
  const result = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
    }),
  });
  requireThat(result.ok, "网盘暂时无法连接，请稍后重试或联系组织管理员。", 503);
  const { access_token, expires_in } = await result.json<{
    access_token: string;
    expires_in: number;
  }>();
  grants.set(env, { value: access_token, expires: Date.now() + (expires_in - 60) * 1000 });
  return access_token;
}

export async function request(env: Env, path: string, init: RequestInit = {}) {
  const url = new URL(path, base);
  requireThat(url.origin === "https://www.googleapis.com" && !url.username && !url.password);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${await accessToken(env)}`);
  const response = await fetch(url, { ...init, headers, redirect: "manual" });
  if (response.status === 403) {
    const detail = await response
      .clone()
      .json<{ error?: { errors?: { reason: string }[] } }>()
      .catch(() => undefined);
    if (detail?.error?.errors?.some((error) => error.reason === "storageQuotaExceeded"))
      throw new Refusal(full, 507);
  }
  return response;
}

const full = "网盘存储空间不足，请联系组织管理员。已上传的文件仍可使用。";

export async function capacity(env: Env) {
  const about = await request(env, "about?fields=storageQuota,maxUploadSize");
  requireThat(about.ok, "无法确认网盘容量，请稍后重试。", 503);
  return about.json<{ maxUploadSize: string; storageQuota: { limit?: string; usage: string } }>();
}

export async function reserve(env: Env, bytes: number) {
  const {
    storageQuota: { limit, usage },
    maxUploadSize,
  } = await capacity(env);
  requireThat(BigInt(bytes) <= BigInt(maxUploadSize), "文件超出大小限制，请重新选择。", 413);
  requireThat(!limit || BigInt(bytes) + BigInt(usage) <= BigInt(limit), full, 507);
  const result = await request(env, "files/generateIds?count=1&space=drive");
  requireThat(result.ok, "网盘暂时无法上传，请稍后重试。", 503);
  const { ids } = await result.json<{ ids: string[] }>();
  requireThat(ids?.[0], "无法创建文件，请重试。", 503);
  return ids[0];
}

export async function start(env: Env, id: string, bytes: number) {
  const response = await request(
    env,
    "/upload/drive/v3/files?uploadType=resumable&fields=id,size,sha256Checksum",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(bytes),
        "X-Upload-Content-Type": "application/octet-stream",
      },
      body: JSON.stringify({ id, name: id, parents: [env.DRIVE_ROOT] }),
    },
  );
  if (response.status === 409) return metadata(env, id);
  const uri = response.headers.get("Location");
  if (!response.ok || !uri) throw new Refusal("网盘暂时无法上传，请稍后重试。", 503);
  return uri;
}

export interface Metadata {
  id: string;
  size?: string;
  sha256Checksum?: string;
}

async function metadata(env: Env, id: string) {
  const result = await request(
    env,
    `files/${encodeURIComponent(id)}?fields=id,size,sha256Checksum`,
  );
  requireThat(result.ok, "暂时无法校验文件，请重试上传。", 503);
  return result.json<Metadata>();
}

export async function transmit(
  env: Env,
  id: string,
  bytes: number,
  uri: string,
  range: string,
  data: ArrayBuffer,
) {
  const result = await request(env, uri, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream", "Content-Range": range },
    body: data,
  });
  if (result.status === 409) return metadata(env, id);
  if (result.status === 404) {
    const next = await start(env, id, bytes);
    return typeof next === "string" ? { offset: 0, uri: next } : next;
  }
  if (result.status === 308) {
    const prefix = result.headers.get("Range");
    const match = /^bytes=0-(\d+)$/i.exec(prefix ?? "");
    requireThat(!prefix || match, "网盘未能确认上传位置，请重试上传。", 503);
    return { offset: match ? Number(match[1]) + 1 : 0 };
  }
  requireThat(result.ok, "上传中断，请重试上传。", 503);
  const proof = await result.json<Metadata>();
  return proof.size && proof.sha256Checksum ? proof : metadata(env, id);
}

export async function thumbnail(env: Env, id: string) {
  const metadata = await request(env, `files/${encodeURIComponent(id)}?fields=thumbnailLink`);
  if (!metadata.ok) return;
  const { thumbnailLink } = await metadata.json<{ thumbnailLink?: string }>();
  if (!thumbnailLink) return;
  const link = URL.parse(thumbnailLink);
  if (link?.protocol !== "https:" || link.username || link.password || link.port) return;
  if (link.hostname !== "www.googleapis.com" && !link.hostname.endsWith(".googleusercontent.com"))
    return;
  const image = await fetch(link, {
    headers: { Authorization: `Bearer ${await accessToken(env)}` },
    redirect: "manual",
  });
  if (image.ok) return image;
}

export async function inspectType(env: Env, id: string) {
  const response = await request(env, `files/${encodeURIComponent(id)}?alt=media`, {
    headers: { Range: "bytes=0-63" },
  });
  requireThat(response.ok && response.body, "无法检查文件类型，请重试上传。", 503);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(64);
  let at = 0;
  try {
    while (at < 64) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes.set(value.subarray(0, 64 - at), at);
      at += value.length;
    }
  } finally {
    await reader.cancel();
  }
  return mediaType(bytes.subarray(0, at));
}
