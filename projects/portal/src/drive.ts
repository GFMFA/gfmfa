import { type Bindings, deny } from "./core.ts";
export const files = "https://www.googleapis.com/drive/v3/files";
export async function drive(e: Bindings, url: string, options: RequestInit = {}) {
  const token = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: e.DRIVE_CLIENT,
      client_secret: e.DRIVE_SECRET,
      refresh_token: e.DRIVE_REFRESH,
      grant_type: "refresh_token",
    }),
  });
  if (!token.ok) deny(502);
  const { access_token } = await token.json<{ access_token: string }>();
  const r = await fetch(url, {
    ...options,
    redirect: "manual",
    headers: { Authorization: `Bearer ${access_token}`, ...options.headers },
  });
  if (!r.ok && r.status !== 308 && r.status !== 416) {
    if (r.status === 403 || r.status === 429) deny(429);
    deny(502);
  }
  return r;
}
export async function start(e: Bindings, name: string, mime: string, size: number, parent: string) {
  const r = await drive(
    e,
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Upload-Content-Type": mime,
        "X-Upload-Content-Length": String(size),
      },
      body: JSON.stringify({ name, parents: [parent] }),
    },
  );
  const uri = r.headers.get("location");
  if (!uri?.startsWith("https://www.googleapis.com/upload/drive/")) deny(502);
  return uri;
}
export function stream(r: Response, mime: string, name: string, download: boolean) {
  const safe =
    /^(image\/(jpeg|png|webp|gif|avif)|video\/(mp4|webm|ogg)|audio\/(mpeg|ogg|mp4|wav|webm)|application\/pdf)$/.test(
      mime,
    );
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": safe ? mime : "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Content-Disposition": `${safe && !download ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name).replaceAll("'", "%27")}`,
    "Accept-Ranges": "bytes",
  });
  for (const key of ["Content-Range", "Content-Length", "ETag"]) {
    const value = r.headers.get(key);
    if (value) headers.set(key, value);
  }
  return new Response(r.body, { status: r.status, headers });
}
