import { Hono } from "hono";
import { z } from "zod";
import { type C, deny, hash, id, now, type Portal, sql, title } from "./core.ts";
import { admin } from "./governance.ts";
import { purgeAsset, startUpload, streamAsset, transferChunk } from "./storage.ts";

const folderIdSchema = z.union([z.uuid(), z.literal("root")]);

type FolderRow = {
  id: string;
  parent: string | null;
  name: string;
  owner_group_id: string | null;
  parent_owner_group_id?: string | null;
};

type EntryRow = {
  id: string;
  folder_id: string;
  asset_id: string;
  name: string;
  creator: string;
  trashed_at: number | null;
  owner_group_id: string | null;
};

async function isGroupLead(c: C, groupId: string) {
  return !!(await sql(
    c,
    "SELECT 1 FROM roster WHERE group_id=? AND member=? AND rank='lead'",
    groupId,
    c.var.member.id,
  ).first());
}

async function loadFolder(c: C, folderId: string) {
  const folder = await sql(
    c,
    `SELECT f.id,f.parent,f.name,f.owner_group_id,p.owner_group_id AS parent_owner_group_id
     FROM folders f LEFT JOIN folders p ON p.id=f.parent
     WHERE f.id=?`,
    folderId,
  ).first<FolderRow>();
  if (!folder) deny(404);
  return folder;
}

async function canWriteFolder(c: C, folder: FolderRow) {
  if (c.var.member.role === "admin") return true;
  if (!folder.owner_group_id) return true;
  return isGroupLead(c, folder.owner_group_id);
}

// Group Leads may manage subfolders under a Folder owned by their Group, not top-level Group Folders.
async function canManageSubfolder(c: C, folder: FolderRow) {
  if (c.var.member.role === "admin") return true;
  if (!folder.owner_group_id || folder.parent_owner_group_id !== folder.owner_group_id) {
    return false;
  }
  return isGroupLead(c, folder.owner_group_id);
}

export const library = new Hono<Portal>();

library.post("/uploads", async (c) => {
  const input = z
    .object({
      name: title,
      size: z.int().positive(),
      mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/),
    })
    .parse(await c.req.json());
  return c.json(await startUpload(c, input));
});

library.put("/uploads/:id", async (c) => c.json(await transferChunk(c, c.req.param("id"), false)));
library.post("/uploads/:id", async (c) => c.json(await transferChunk(c, c.req.param("id"), true)));
library.get("/assets/:id", (c) => streamAsset(c, c.req.param("id")));

library.post("/assets/:id/purge", async (c) => {
  admin(c);
  await purgeAsset(c, c.req.param("id"));
  return c.json({});
});

library.get("/files", async (c) => {
  const isAdmin = c.var.member.role === "admin" ? 1 : 0;
  const memberId = c.var.member.id;
  const [folders, entries, assets] = await c.env.DB.batch([
    sql(
      c,
      `SELECT f.id,f.parent,f.name,f.owner_group_id,
         CASE WHEN ?=1 OR f.owner_group_id IS NULL OR EXISTS(
           SELECT 1 FROM roster r WHERE r.group_id=f.owner_group_id AND r.member=? AND r.rank='lead'
         ) THEN 1 ELSE 0 END AS canWrite,
         CASE WHEN f.id!='root' AND (?=1 OR (
           f.owner_group_id IS NOT NULL AND p.owner_group_id=f.owner_group_id AND EXISTS(
             SELECT 1 FROM roster r WHERE r.group_id=f.owner_group_id AND r.member=? AND r.rank='lead'
           )
         )) THEN 1 ELSE 0 END AS canManage
       FROM folders f LEFT JOIN folders p ON p.id=f.parent
       ORDER BY f.name`,
      isAdmin,
      memberId,
      isAdmin,
      memberId,
    ),
    sql(
      c,
      `SELECT e.id,e.folder_id,e.asset_id,e.name,e.creator,e.created,e.trashed_at,
         a.mime,a.size,a.name AS asset_name,f.owner_group_id,
         CASE WHEN ?=1 OR e.creator=? OR EXISTS(
           SELECT 1 FROM roster r
           WHERE r.group_id=f.owner_group_id AND r.member=? AND r.rank='lead'
         ) THEN 1 ELSE 0 END AS canManage
       FROM library_entries e
       JOIN assets a ON a.id=e.asset_id AND a.status='active'
       JOIN folders f ON f.id=e.folder_id
       WHERE e.trashed_at IS NULL
         OR ?=1
         OR e.creator=?
         OR EXISTS(
           SELECT 1 FROM roster r
           WHERE r.group_id=f.owner_group_id AND r.member=? AND r.rank='lead'
         )
       ORDER BY e.name`,
      isAdmin,
      memberId,
      memberId,
      isAdmin,
      memberId,
      memberId,
    ),
    sql(
      c,
      `SELECT id,name,size,mime,status,uploader,created FROM assets
       WHERE status IN ('active','purging') AND (?=1 OR uploader=?)
       ORDER BY created DESC`,
      isAdmin,
      memberId,
    ),
  ]);
  return c.json({
    folders: folders.results,
    entries: entries.results,
    assets: assets.results,
  });
});

library.post("/folders", async (c) => {
  const data = z
    .object({
      name: title,
      requestId: z.uuid().optional(),
      parent: folderIdSchema.default("root"),
      group: z.uuid().nullable().default(null),
    })
    .parse(await c.req.json());

  const parent = await loadFolder(c, data.parent);
  const isAdmin = c.var.member.role === "admin";
  let ownerGroup = data.group;
  if (!isAdmin) {
    if (!parent.owner_group_id || !(await isGroupLead(c, parent.owner_group_id))) deny();
    if (data.group && data.group !== parent.owner_group_id) deny();
    ownerGroup = parent.owner_group_id;
  }

  const key = id();
  const request = data.requestId ?? id();
  const fingerprint = await hash(c.env, JSON.stringify({ ...data, group: ownerGroup }));
  const inserted = await sql(
    c,
    `INSERT INTO folders(id,parent,name,owner_group_id,creator,request,fingerprint,created)
     VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(creator,request) DO NOTHING`,
    key,
    parent.id,
    data.name,
    ownerGroup,
    c.var.member.id,
    request,
    fingerprint,
    now(),
  ).run();
  if (!inserted.meta.changes) {
    const existing = await sql(
      c,
      "SELECT id,fingerprint FROM folders WHERE creator=? AND request=?",
      c.var.member.id,
      request,
    ).first<{ id: string; fingerprint: string }>();
    if (!existing || existing.fingerprint !== fingerprint) deny(409);
    return c.json({ id: existing.id });
  }
  return c.json({ id: key });
});

library.post("/folders/:id", async (c) => {
  const folderId = c.req.param("id");
  if (folderId === "root") deny();
  const folder = await loadFolder(c, folderId);
  if (!(await canManageSubfolder(c, folder))) deny();
  const data = z
    .object({
      name: title.optional(),
      group: z.uuid().nullable().optional(),
    })
    .parse(await c.req.json());
  if (
    c.var.member.role !== "admin" &&
    data.group !== undefined &&
    data.group !== folder.owner_group_id
  ) {
    deny();
  }
  await sql(
    c,
    "UPDATE folders SET name=?,owner_group_id=? WHERE id=?",
    data.name ?? folder.name,
    data.group === undefined ? folder.owner_group_id : data.group,
    folderId,
  ).run();
  return c.json({});
});

library.post("/folders/:id/delete", async (c) => {
  const folderId = c.req.param("id");
  if (folderId === "root") deny();
  const folder = await loadFolder(c, folderId);
  if (!(await canManageSubfolder(c, folder))) deny();
  const deleted = await sql(
    c,
    `DELETE FROM folders WHERE id=?
       AND NOT EXISTS(SELECT 1 FROM folders WHERE parent=?)
       AND NOT EXISTS(SELECT 1 FROM library_entries WHERE folder_id=?)`,
    folderId,
    folderId,
    folderId,
  ).run();
  if (!deleted.meta.changes) deny(409);
  return c.json({});
});

library.post("/library/entries", async (c) => {
  const data = z
    .object({
      assetId: z.uuid(),
      folderId: folderIdSchema.default("root"),
      name: title.optional(),
    })
    .parse(await c.req.json());
  const folder = await loadFolder(c, data.folderId);
  if (!(await canWriteFolder(c, folder))) deny();
  const asset = await sql(
    c,
    "SELECT id,name FROM assets WHERE id=? AND status='active'",
    data.assetId,
  ).first<{ id: string; name: string }>();
  if (!asset) deny(404);
  const entryId = id();
  await sql(
    c,
    `INSERT INTO library_entries(id,folder_id,asset_id,name,creator,created)
     VALUES(?,?,?,?,?,?)`,
    entryId,
    folder.id,
    asset.id,
    data.name ?? asset.name,
    c.var.member.id,
    now(),
  ).run();
  return c.json({ id: entryId });
});

library.post("/library/entries/:id", async (c) => {
  const entryId = c.req.param("id");
  const entry = await sql(
    c,
    `SELECT e.id,e.folder_id,e.asset_id,e.name,e.creator,e.trashed_at,f.owner_group_id
     FROM library_entries e JOIN folders f ON f.id=e.folder_id
     WHERE e.id=?`,
    entryId,
  ).first<EntryRow>();
  if (!entry) deny(404);

  const isAdmin = c.var.member.role === "admin" ? 1 : 0;
  const actorId = c.var.member.id;
  const authGuard = `(? = 1 OR library_entries.creator = ? OR EXISTS(
    SELECT 1 FROM folders f JOIN roster r ON r.group_id=f.owner_group_id
    WHERE f.id=library_entries.folder_id AND r.member=? AND r.rank='lead'
  ))`;

  if (
    !isAdmin &&
    entry.creator !== actorId &&
    (!entry.owner_group_id || !(await isGroupLead(c, entry.owner_group_id)))
  ) {
    deny();
  }

  const data = z
    .object({
      name: title.optional(),
      folderId: folderIdSchema.optional(),
      trash: z.boolean().optional(),
      restore: z.boolean().optional(),
      purge: z.boolean().optional(),
    })
    .parse(await c.req.json());

  if (data.purge) {
    if (entry.trashed_at === null) deny(409);
    const removed = await sql(
      c,
      `DELETE FROM library_entries WHERE id=? AND trashed_at IS NOT NULL AND ${authGuard}`,
      entryId,
      isAdmin,
      actorId,
      actorId,
    ).run();
    if (!removed.meta.changes) deny(409);
    return c.json({});
  }

  let targetFolder = entry.folder_id;
  if (data.folderId !== undefined && data.folderId !== entry.folder_id) {
    const dest = await loadFolder(c, data.folderId);
    if (!(await canWriteFolder(c, dest))) deny();
    targetFolder = dest.id;
  }

  const nextTrashed = data.trash ? now() : data.restore ? null : entry.trashed_at;
  const updated = await sql(
    c,
    `UPDATE library_entries SET name=?,folder_id=?,trashed_at=?
     WHERE id=? AND folder_id=? AND ${authGuard}`,
    data.name ?? entry.name,
    targetFolder,
    nextTrashed,
    entryId,
    entry.folder_id,
    isAdmin,
    actorId,
    actorId,
  ).run();
  if (!updated.meta.changes) deny(409);
  return c.json({});
});

library.post("/avatar", async (c) => {
  const data = z
    .object({ id: z.uuid().nullable().default(null), sync: z.boolean().default(false) })
    .parse(await c.req.json());
  const result = await sql(
    c,
    `UPDATE members SET avatar=?,sync_avatar=? WHERE id=?
     AND (? IS NULL OR EXISTS(
       SELECT 1 FROM assets
       WHERE id=? AND mime IN ('image/jpeg','image/png','image/webp','image/gif','image/avif')
         AND status='active'
     ))`,
    data.sync ? null : data.id,
    data.sync ? 1 : 0,
    c.var.member.id,
    data.sync ? null : data.id,
    data.sync ? null : data.id,
  ).run();
  if (!result.meta.changes) deny(400);
  return c.json({});
});
