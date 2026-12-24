import { type Bindings, deny } from "./core.ts";
export const files = "https://www.googleapis.com/drive/v3/files";
type DriveAuth = Bindings | { accessToken: string };
async function credential(e: DriveAuth) {
  if ("accessToken" in e) return e.accessToken;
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
  if (!access_token) deny(502);
  return access_token;
}

export async function drive(
  e: DriveAuth,
  url: string,
  options: RequestInit = {},
  rollback?: D1PreparedStatement,
  allowMissing = false,
) {
  const access_token = await credential(e).catch(async (error) => {
    await rollback?.run();
    throw error;
  });
  const r = await fetch(url, {
    ...options,
    redirect: "manual",
    headers: { Authorization: `Bearer ${access_token}`, ...options.headers },
  });
  if (allowMissing && r.status === 404) return r;
  if (
    !r.ok &&
    !(options.method === "PUT" && r.status === 308) &&
    !(options.method === undefined && r.status === 416)
  ) {
    if (r.status >= 400 && r.status < 500 && r.status !== 408) await rollback?.run();
    if (r.status === 403 || r.status === 429) deny(429);
    deny(502);
  }
  return r;
}
export const folderMime = "application/vnd.google-apps.folder";
type Metadata = { id: string; trashed: boolean; parents: string[]; mimeType: string };
export async function search<T>(
  e: DriveAuth,
  q: string,
  fields: string,
  pageSize: number,
  cursor?: string,
) {
  const params = new URLSearchParams({
    q,
    fields: "nextPageToken,incompleteSearch,files(" + fields + ")",
    pageSize: String(pageSize),
  });
  if (cursor) params.set("pageToken", cursor);
  const response = await drive(e, files + "?" + params);
  const page = await response.json<{
    files: T[];
    incompleteSearch?: boolean;
    nextPageToken?: string;
  }>();
  if (!Array.isArray(page.files) || page.incompleteSearch) deny(502);
  return page;
}
export async function locate(
  e: DriveAuth,
  portalId: string,
  parent: string,
  kind: "folder" | "asset",
) {
  const page = await search<Metadata>(
    e,
    `appProperties has { key='portalId' and value='${portalId}' }`,
    "id,trashed,parents,mimeType",
    2,
  );
  if (page.nextPageToken || page.files.length > 1) deny(502);
  const file = page.files[0];
  if (!file) return;
  if (
    !file.id ||
    file.trashed !== false ||
    file.parents?.length !== 1 ||
    file.parents[0] !== parent ||
    !file.mimeType ||
    (file.mimeType === folderMime) !== (kind === "folder")
  )
    deny(502);
  return file.id;
}

// A confirmed write already has a durable intent. Leave it for reconciliation on D1 failure.
export async function commit(
  statement: D1PreparedStatement,
  key: string,
  unlock?: D1PreparedStatement,
) {
  try {
    await statement.run();
  } catch {
    console.error({ event: "drive_pending", id: key });
    await unlock?.run().catch(() => console.error({ event: "upload_locked", id: key }));
  }
}
export async function start(
  e: DriveAuth,
  portalId: string,
  name: string,
  mime: string,
  size: number,
  parent: string,
) {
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
      body: JSON.stringify({ name, parents: [parent], appProperties: { portalId } }),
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
