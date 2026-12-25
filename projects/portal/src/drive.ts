import { type Bindings, deny } from "./core.ts";

export const files = "https://www.googleapis.com/drive/v3/files";
export const folderMime = "application/vnd.google-apps.folder";
export type DriveAuth = Bindings | { accessToken: string };

export class DriveRejectedError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Drive rejected request (${status})`);
    this.status = status;
  }
}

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

export async function driveFetch(
  e: DriveAuth,
  url: string,
  options: RequestInit = {},
  allowMissing = false,
) {
  const accessToken = await credential(e);
  const response = await fetch(url, {
    ...options,
    redirect: "manual",
    headers: { Authorization: `Bearer ${accessToken}`, ...options.headers },
  });
  if (allowMissing && response.status === 404) return response;
  if (
    !response.ok &&
    !(options.method === "PUT" && response.status === 308) &&
    !(options.method === undefined && response.status === 416)
  ) {
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      throw new DriveRejectedError(response.status);
    }
    deny(502);
  }
  return response;
}

type Metadata = { id: string; trashed: boolean; parents: string[]; mimeType: string };

export async function locateAsset(e: DriveAuth, portalId: string, rootFolderId: string) {
  const params = new URLSearchParams({
    q: `appProperties has { key='portalId' and value='${portalId}' }`,
    fields: "nextPageToken,incompleteSearch,files(id,trashed,parents,mimeType)",
    pageSize: "2",
  });
  const response = await driveFetch(e, `${files}?${params}`);
  const page = await response.json<{
    files: Metadata[];
    incompleteSearch?: boolean;
    nextPageToken?: string;
  }>();
  if (!Array.isArray(page.files) || page.incompleteSearch) deny(502);
  if (page.nextPageToken || page.files.length > 1) deny(502);
  const file = page.files[0];
  if (!file) return;
  if (
    !file.id ||
    file.trashed !== false ||
    file.parents?.length !== 1 ||
    file.parents[0] !== rootFolderId ||
    !file.mimeType ||
    file.mimeType === folderMime
  ) {
    deny(502);
  }
  return file.id;
}

export async function startResumableUpload(
  e: DriveAuth,
  portalId: string,
  name: string,
  mime: string,
  size: number,
  rootFolderId: string,
) {
  const response = await driveFetch(
    e,
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Upload-Content-Type": mime,
        "X-Upload-Content-Length": String(size),
      },
      body: JSON.stringify({ name, parents: [rootFolderId], appProperties: { portalId } }),
    },
  );
  const uri = response.headers.get("location");
  if (!uri?.startsWith("https://www.googleapis.com/upload/drive/")) deny(502);
  return uri;
}

export async function deleteDriveFile(e: DriveAuth, driveId: string) {
  return driveFetch(e, `${files}/${driveId}`, { method: "DELETE" }, true);
}

export async function checkDriveFileExists(e: DriveAuth, driveId: string) {
  const response = await driveFetch(e, `${files}/${driveId}?fields=id,trashed`, {}, true);
  if (response.status === 404) return false;
  return true;
}

export async function streamDriveFile(e: DriveAuth, driveId: string, range?: string) {
  return driveFetch(e, `${files}/${driveId}?alt=media`, {
    headers: range ? { Range: range } : {},
  });
}

export function streamResponse(r: Response, mime: string, name: string, download: boolean) {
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
