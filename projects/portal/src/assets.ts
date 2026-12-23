import { Hono } from "hono";
import { z } from "zod";
import { type C, deny, hash, id, now, type Portal, sql, title } from "./core.ts";
import { commit, drive, files, folderMime, locate, start, stream } from "./drive.ts";
import { activate, linkFolder, parentDrive, transition } from "./drive-recovery.ts";

type Asset = {
  id: string;
  uri: string;
  ticket: string | null;
  claimed: number | null;
  drive: string;
  folder_id: string | null;
  size: number;
  offset: number;
  status: string;
  uploader: string;
  name: string;
  mime: string;
};
export const library = new Hono<Portal>();
library.post("/uploads", async (c) => {
  const { name, size, mime, folder_id } = z
    .object({
      name: title,
      size: z.int().positive(),
      mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/),
      folder_id: z
        .union([z.uuid(), z.literal("root")])
        .nullable()
        .default(null),
    })
    .parse(await c.req.json());
  if (size > Number(c.env.MAX_BYTES)) deny(413);
  const key = id();
  const uri = await start(c.env, key, name, mime, size, await parentDrive(c.env, folder_id));
  await sql(
    c,
    "INSERT INTO assets(id,name,size,mime,folder_id,uploader,uri,orphan) VALUES(?,?,?,?,?,?,?,?)",
    key,
    name,
    size,
    mime,
    folder_id,
    c.var.member.id,
    uri,
    now(),
  ).run();
  return c.json({ id: key });
});
function chunkRange(c: C, file: Asset, probe: boolean) {
  const range = probe ? `bytes */${file.size}` : (c.req.header("content-range") ?? "");
  if (!probe) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if (!match || Number(match[3]) !== file.size) deny(400);
    const [, from, to] = match.map(Number);
    const length = to - from + 1;
    if (
      from !== file.offset ||
      to >= file.size ||
      length < 1 ||
      length > 8388608 ||
      length !== Number(c.req.header("content-length")) ||
      (to + 1 < file.size && length % 262144)
    )
      deny(400);
  }
  const final = !probe && range.endsWith("-" + (file.size - 1) + "/" + file.size);
  return { range, final };
}
async function transfer(c: C, probe: boolean) {
  const key = c.req.param("id");
  const file = await sql(
    c,
    "SELECT * FROM assets WHERE id=? AND uploader=?",
    key,
    c.var.member.id,
  ).first<Asset>();
  if (!file) deny(404);
  if (file.status === "active") return c.json({ offset: file.size, id: key });
  // A probe owns its own ticket; it may only replace an expired transfer.
  if (file.ticket && (!probe || !file.claimed || file.claimed >= now() - 3600)) deny(409);
  const done = { offset: file.size, id: key };
  if (file.status === "finalizing") {
    const driveId = await locate(c.env, file.id, await parentDrive(c.env, file.folder_id), "asset");
    if (driveId) {
      await commit(activate(c.env, file, driveId), file.id);
      return c.json(done);
    }
    if (!probe) deny(409);
  } else if (file.status !== "uploading") deny(409);
  const { range, final } = chunkRange(c, file, probe);
  const ticket = id();
  const claim = await sql(
    c,
    `UPDATE assets SET claimed=?,ticket=?,status=?
    WHERE id=? AND status=? AND ticket IS ? AND offset=?`,
    now(),
    ticket,
    final ? "finalizing" : file.status,
    key,
    file.status,
    file.ticket,
    file.offset,
  ).run();
  if (!claim.meta.changes) deny(409);
  const unlock = sql(c, "UPDATE assets SET ticket=NULL WHERE id=? AND ticket=?", key, ticket);
  try {
    const { offset, save } = await sendChunk(c, { ...file, ticket }, probe, range);
    await commit(save, file.id, unlock);
    return c.json(offset === file.size ? done : { offset });
  } catch (error) {
    // Preserve an uncertain final chunk for lookup, but allow the client to check its session now.
    await unlock.run();
    throw error;
  }
}
async function sendChunk(c: C, file: Asset, probe: boolean, range: string) {
  const key = file.id;
  const release = sql(
    c,
    "UPDATE assets SET status='uploading',ticket=NULL,claimed=NULL WHERE id=? AND ticket IS ?",
    key,
    file.ticket,
  );
  const r = await drive(
    c.env,
    file.uri,
    {
      method: "PUT",
      headers: { "Content-Range": range, "Content-Type": file.mime },
      body: probe ? new Uint8Array() : c.req.raw.body,
    },
    probe ? undefined : release,
  );
  if (r.status === 308) {
    const received = r.headers.get("Range");
    const offset = received ? Number(received.split("-")[1]) + 1 : 0;
    return {
      offset,
      save: sql(
        c,
        "UPDATE assets SET offset=max(offset,?),status='uploading',claimed=NULL,ticket=NULL WHERE id=? AND ticket IS ? AND status IN ('uploading','finalizing')",
        offset,
        key,
        file.ticket,
      ),
    };
  }
  if (!r.ok) deny(502);
  const data = await r.json<{ id: string }>();
  if (!data.id) deny(502);
  return { offset: file.size, save: activate(c.env, file, data.id) };
}
library.put("/uploads/:id", (c) => transfer(c, false));
library.post("/uploads/:id", (c) => transfer(c, true));
library.get("/assets/:id", async (c) => {
  const file = await sql(
    c,
    "SELECT * FROM assets WHERE id=? AND status='active'",
    c.req.param("id"),
  ).first<Asset>();
  if (!file) deny(404);
  const range = c.req.header("Range");
  const r = await drive(c.env, `${files}/${file.drive}?alt=media`, {
    headers: range ? { Range: range } : {},
  });
  return stream(r, file.mime, file.name, c.req.query("download") !== undefined);
});
library.get("/files", async (c) => {
  const [folders, assets] = await c.env.DB.batch([
    sql(
      c,
      "SELECT id,name,parent,owner_group_id FROM folders WHERE id!='root' AND status='active' ORDER BY name",
    ),
    sql(
      c,
      "SELECT id,name,folder_id,size,mime,status,uploader FROM assets WHERE status='active' AND (folder_id IS NOT NULL OR uploader=? OR ?) OR (status='trashed' AND ?) ORDER BY name",
      c.var.member.id,
      c.var.member.role === "admin",
      c.var.member.role === "admin",
    ),
  ]);
  return c.json({ folders: folders.results, assets: assets.results });
});
library.post("/folders", async (c) => {
  const data = z
    .object({
      name: title,
      requestId: z.uuid().optional(),
      parent: z.uuid().nullable().default(null),
      group: z.uuid().nullable().default(null),
    })
    .parse(await c.req.json());
  if (data.group && c.var.member.role !== "admin" && !(await lead(c, data.group))) deny();
  const key = id();
  const actor = c.var.member.id;
  const request = data.requestId ?? id();
  const fingerprint = await hash(c.env, JSON.stringify(data));
  const parent = await parentDrive(c.env, data.parent);
  const claim = await sql(
    c,
    `INSERT INTO folders(id,parent,name,owner_group_id,creator,request,fingerprint,claimed,status)
    VALUES(?,?,?,?,?,?,?,?,'creating') ON CONFLICT(creator,request) DO NOTHING`,
    key,
    data.parent,
    data.name,
    data.group,
    actor,
    request,
    fingerprint,
    now(),
  ).run();
  if (!claim.meta.changes) {
    const existing = await sql(
      c,
      "SELECT id,drive,fingerprint FROM folders WHERE creator=? AND request=?",
      actor,
      request,
    ).first<{ id: string; drive: string | null; fingerprint: string }>();
    if (!existing || existing.fingerprint !== fingerprint) deny(409);
    if (!existing.drive) {
      const found = await locate(c.env, existing.id, parent, "folder");
      if (!found) deny(409);
      await commit(linkFolder(c.env, existing.id, found), existing.id);
    }
    return c.json({ id: existing.id });
  }
  const result = await drive(
    c.env,
    files,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: data.name,
        mimeType: folderMime,
        parents: [parent],
        appProperties: { portalId: key, portalKind: "folder" },
      }),
    },
    sql(c, "DELETE FROM folders WHERE id=? AND status='creating'", key),
  );
  const created = await result.json<{ id: string }>();
  if (!created.id) deny(502);
  await commit(linkFolder(c.env, key, created.id), key);
  return c.json({ id: key });
});
async function lead(c: C, group_id: string) {
  return sql(
    c,
    "SELECT 1 FROM roster WHERE group_id=? AND member=? AND rank='lead'",
    group_id,
    c.var.member.id,
  ).first();
}
library.post("/assets/:id", async (c) => {
  const data = z
    .object({
      folder: z.union([z.uuid(), z.literal("root")]).nullable(),
      purge: z.boolean().optional(),
    })
    .parse(await c.req.json());
  const file = await sql(
    c,
    "SELECT a.*,f.owner_group_id FROM assets a LEFT JOIN folders f ON a.folder_id=f.id WHERE a.id=? AND a.status!='purged'",
    c.req.param("id"),
  ).first<Asset & { owner_group_id: string }>();
  if (!file) deny(404);
  if (file.status !== "active" && file.status !== "trashed") deny(409);
  const admin = c.var.member.role === "admin";
  const restore = file.status === "trashed";
  if (restore && !admin) deny();
  if (data.purge) {
    if (!admin || !restore) deny();
    await transition(c.env, file, { status: "purging" });
    return c.json({});
  }
  if (restore && !data.folder) deny(400);
  if (
    !admin &&
    file.uploader !== c.var.member.id &&
    (!file.owner_group_id || !(await lead(c, file.owner_group_id)))
  )
    deny();
  const from = await parentDrive(c.env, file.folder_id);
  const to = await parentDrive(c.env, data.folder);
  if (file.folder_id !== data.folder || restore) {
    await transition(c.env, file, {
      status: restore ? "restoring" : "moving",
      from,
      to,
      target: data.folder,
    });
  }
  return c.json({});
});
library.post("/avatar", async (c) => {
  const data = z
    .object({ id: z.uuid().nullable().default(null), sync: z.boolean().default(false) })
    .parse(await c.req.json());
  const result = await sql(
    c,
    `UPDATE members SET avatar=?,sync_avatar=? WHERE id=?
    AND (? IS NULL OR EXISTS(SELECT 1 FROM assets WHERE id=? AND mime IN ('image/jpeg','image/png','image/webp','image/gif','image/avif') AND status='active'))`,
    data.sync ? null : data.id,
    data.sync,
    c.var.member.id,
    data.id,
    data.id,
  ).run();
  if (!result.meta.changes) deny(400);
  return c.json({});
});
