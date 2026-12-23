import { Hono } from "hono";
import { z } from "zod";
import { type C, deny, id, now, type Portal, sql, title } from "./core.ts";
import { drive, files, start, stream } from "./drive.ts";

type Asset = {
  id: string;
  uri: string;
  drive: string;
  folder_id: string | null;
  size: number;
  offset: number;
  status: string;
  uploader: string;
  name: string;
  mime: string;
};
async function folder(c: C, key: string | null) {
  if (!key || key === "root") return c.env.DRIVE_ROOT;
  const row = await sql(c, "SELECT drive FROM folders WHERE id=?", key).first<{ drive: string }>();
  if (!row) deny(404);
  return row.drive;
}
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
  const uri = await start(c.env, name, mime, size, await folder(c, folder_id));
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
  if (file.status !== "uploading") deny(409);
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
  const r = await drive(c.env, file.uri, {
    method: "PUT",
    headers: { "Content-Range": range, "Content-Type": file.mime },
    body: probe ? new Uint8Array() : c.req.raw.body,
  });
  if (r.status === 308) {
    const received = r.headers.get("Range");
    const offset = received ? Number(received.split("-")[1]) + 1 : 0;
    await sql(c, "UPDATE assets SET offset=? WHERE id=? AND status='uploading'", offset, key).run();
    return c.json({ offset });
  }
  if (!r.ok) deny(502);
  const data = await r.json<{ id: string }>();
  if (!data.id) deny(502);
  await sql(
    c,
    "UPDATE assets SET status='active',uri=NULL,drive=?,offset=size,orphan=? WHERE id=?",
    data.id,
    now(),
    key,
  ).run();
  return c.json({ id: key, offset: file.size });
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
    sql(c, "SELECT id,name,parent,owner_group_id FROM folders WHERE id!='root' ORDER BY name"),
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
      parent: z.uuid().nullable().default(null),
      group: z.uuid().nullable().default(null),
    })
    .parse(await c.req.json());
  if (data.group && c.var.member.role !== "admin" && !(await lead(c, data.group))) deny();
  const result = await drive(c.env, files, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: data.name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [await folder(c, data.parent)],
    }),
  });
  const key = id();
  await sql(
    c,
    "INSERT INTO folders(id,parent,drive,name,owner_group_id) VALUES(?,?,?,?,?)",
    key,
    data.parent,
    (await result.json<{ id: string }>()).id,
    data.name,
    data.group,
  ).run();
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
    "SELECT a.*,f.owner_group_id FROM assets a LEFT JOIN folders f ON a.folder_id=f.id WHERE a.id=? AND a.status IN ('active','trashed')",
    c.req.param("id"),
  ).first<Asset & { owner_group_id: string }>();
  if (!file) deny(404);
  const admin = c.var.member.role === "admin";
  const restore = file.status === "trashed";
  if (restore && !admin) deny();
  if (data.purge) {
    if (!admin || !restore) deny();
    await drive(c.env, `${files}/${file.drive}`, { method: "DELETE" });
    await sql(c, "UPDATE assets SET status='purged',drive=NULL WHERE id=?", file.id).run();
    return c.json({});
  }
  if (restore && !data.folder) deny(400);
  if (
    !admin &&
    file.uploader !== c.var.member.id &&
    (!file.owner_group_id || !(await lead(c, file.owner_group_id)))
  )
    deny();
  const from = await folder(c, file.folder_id);
  const to = await folder(c, data.folder);
  if (file.folder_id !== data.folder || restore) {
    const params =
      from === to ? "" : `?${new URLSearchParams({ addParents: to, removeParents: from })}`;
    if (from !== to || restore)
      await drive(c.env, `${files}/${file.drive}${params}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(restore ? { trashed: false } : {}),
      });
    await sql(
      c,
      "UPDATE assets SET status='active',folder_id=?,orphan=? WHERE id=?",
      data.folder,
      data.folder ? null : now(),
      file.id,
    ).run();
  }
  return c.json({});
});
library.post("/avatar", async (c) => {
  const data = z
    .object({ id: z.uuid().nullable().default(null), sync: z.boolean().default(false) })
    .parse(await c.req.json());
  if (
    data.id &&
    !(await sql(
      c,
      "SELECT id FROM assets WHERE id=? AND mime IN ('image/jpeg','image/png','image/webp','image/gif','image/avif') AND status='active'",
      data.id,
    ).first())
  )
    deny(400);
  await sql(
    c,
    "UPDATE members SET avatar=?,sync_avatar=? WHERE id=?",
    data.sync ? null : data.id,
    data.sync,
    c.var.member.id,
  ).run();
  return c.json({});
});
