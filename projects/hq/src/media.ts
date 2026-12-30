import type { Env } from "../cloudflare.config.ts";
import { checkGate, isSchemaError, Refusal, requireThat, transact } from "./database.ts";
import { bounded, request as driveRequest, thumbnail } from "./google.ts";
import { mediaType } from "./media-type.ts";
import type { Handle } from "./records.ts";
import { actor, memberTx } from "./scope.ts";
import { opaque } from "./secrets.ts";

export async function mediaCode(env: Env, session: string) {
  return memberTx(env, session, async (tx) => {
    const code = opaque();
    tx.writes.push(
      tx.sql(
        "INSERT INTO media_grants(id, session_id, expires_at) VALUES (?, ?, ?)",
        code,
        session,
        tx.now + 60000,
      ),
    );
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
    const grant = await tx
      .sql("SELECT id, session_id, expires_at FROM media_grants WHERE id = ?", code)
      .first<{ id: string; session_id: string; expires_at: number }>();
    requireThat(grant && grant.expires_at > tx.now);
    tx.guard("SELECT 1 FROM media_grants WHERE id = ? AND expires_at > ?", code, tx.now);
    await actor(tx, grant.session_id);
    const id = opaque();
    tx.writes.push(
      tx.sql("DELETE FROM media_grants WHERE id = ?", code),
      tx.sql(
        "INSERT INTO media_sessions(id, session_id, expires_at) VALUES (?, ?, ?)",
        id,
        grant.session_id,
        tx.now + 86400000,
      ),
    );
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
    const match = /^\/m\/([a-f0-9-]+)$/.exec(url.pathname);
    requireThat(match && (request.method === "GET" || request.method === "HEAD"));
    return await download(env, request, headers, match[1]);
  } catch (error) {
    if (isSchemaError(error)) return new Response(null, { status: 503, headers });
    if (!(error instanceof Refusal)) console.error("Unexpected failure serving HQ media.");
    return new Response(null, { status: error instanceof Refusal ? error.status : 503, headers });
  }
}

export const PERMIT_SQL = `SELECT
  inst.schema_version, inst.installation, inst.closed, inst.epoch, inst.incident,
  m.id AS member_id, m.active AS member_active,
  h.id AS handle_id, h.physical_id, h.bytes, h.name AS handle_name, h.mime,
  h.kind AS handle_kind, h.owner_id, h.space_id, h.post_id,
  sp.id AS space_exists, sp.is_private,
  sm.member_id AS space_member,
  om.active AS owner_member_active, om.avatar_handle_id AS owner_member_avatar,
  oe.id AS owner_entry_id, oe.trashed AS owner_entry_trashed, op.trashed AS owner_post_trashed,
  oi.handle_id AS owner_item_handle, oi.name AS owner_item_name, oi.removed_root_id AS owner_item_removed
FROM installation inst
LEFT JOIN media_sessions md ON md.id = ?1 AND md.expires_at > ?2
LEFT JOIN sessions s ON s.id = md.session_id AND s.expires_at > ?2
LEFT JOIN members m ON m.id = s.member_id AND m.active = 1
LEFT JOIN handles h ON h.id = ?3
LEFT JOIN spaces sp ON sp.id = h.space_id
LEFT JOIN space_members sm ON sm.space_id = sp.id AND sm.member_id = m.id
LEFT JOIN members om ON h.kind = 'avatar' AND om.id = h.owner_id
LEFT JOIN entries oe ON h.kind = 'attachment' AND oe.id = h.owner_id
LEFT JOIN posts op ON oe.id IS NOT NULL AND op.id = oe.post_id
LEFT JOIN drive_items oi ON h.kind = 'file' AND oi.id = h.owner_id
WHERE inst.id = 1`;

async function permit(env: Env, cookie: string, id: string): Promise<Handle> {
  let row: {
    schema_version: number;
    installation: string;
    closed: number;
    epoch: number;
    incident: string | null;
    member_id: string | null;
    member_active: number | null;
    handle_id: string | null;
    physical_id: string | null;
    bytes: number | null;
    handle_name: string | null;
    mime: string | null;
    handle_kind: Handle["kind"] | null;
    owner_id: string | null;
    space_id: string | null;
    post_id: string | null;
    space_exists: string | null;
    is_private: number | null;
    space_member: string | null;
    owner_member_active: number | null;
    owner_member_avatar: string | null;
    owner_entry_id: string | null;
    owner_entry_trashed: number | null;
    owner_post_trashed: number | null;
    owner_item_handle: string | null;
    owner_item_name: string | null;
    owner_item_removed: string | null;
  } | null;
  try {
    row = await env.DB.prepare(PERMIT_SQL).bind(cookie, Date.now(), id).first();
  } catch (error) {
    if (!isSchemaError(error)) {
      console.error(JSON.stringify({ event: "media-permit-read-failed" }));
    }
    throw new Refusal("服务暂停，请稍后再试。", 503);
  }
  checkGate(row ?? undefined, false);
  requireThat(row?.member_id && row.member_active === 1, "请重新登录。", 401);
  requireThat(
    row.handle_id &&
      row.physical_id &&
      row.handle_kind &&
      row.owner_id &&
      row.space_id &&
      row.space_exists &&
      (row.is_private === 0 || row.space_member !== null),
  );
  const handle: Handle = {
    id: row.handle_id,
    physical: row.physical_id,
    bytes: row.bytes ?? 0,
    name: row.handle_name ?? "",
    mime: row.mime ?? "application/octet-stream",
    kind: row.handle_kind,
    owner: row.owner_id,
    space: row.space_id,
    post: row.post_id ?? undefined,
  };
  if (handle.kind === "avatar") {
    requireThat(row.owner_member_active === 1 && row.owner_member_avatar === id);
    return handle;
  }
  if (handle.kind === "attachment") {
    requireThat(row.owner_entry_id && !row.owner_entry_trashed && !row.owner_post_trashed);
    return handle;
  }
  requireThat(handle.kind === "file");
  requireThat(row.owner_item_handle === id && !row.owner_item_removed && row.owner_item_name);
  return { ...handle, name: row.owner_item_name };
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
    requireThat(asset.mime.startsWith("image/"));
    const preview = await smallPreview(env, request, headers, cookie, id, asset.physical);
    if (preview) return preview;
    requireThat(asset.bytes <= 2 * 1024 * 1024);
  }
  const range = request.headers.get("range");
  requireThat(!range || /^bytes=(?:\d+-\d*|-\d+)$/.test(range), "请求的范围有误。", 416);
  const result = await driveRequest(env, `files/${encodeURIComponent(asset.physical)}?alt=media`, {
    headers: range ? { Range: range } : {},
  });
  const latest = await permit(env, cookie, id);
  requireThat(latest.physical === asset.physical);
  if (result.status === 404) throw new Refusal("此内容不可用", 404);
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
    !new URL(request.url).searchParams.has("download") && latest.mime.startsWith("image/");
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
