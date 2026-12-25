import { type Bindings, type C, deny, id, now, sql, streamMediaResponse } from "./core.ts";
import {
  checkDriveFileExists,
  DriveRejectedError,
  deleteDriveFile,
  driveFetch,
  locateAsset,
  startResumableUpload,
  streamDriveFile,
} from "./drive.ts";

export type AssetRecord = {
  id: string;
  uploader: string;
  name: string;
  size: number;
  mime: string;
  drive: string | null;
  uri: string | null;
  offset: number;
  status: "uploading" | "finalizing" | "active" | "purging" | "purged";
  created: number;
  claimed: number | null;
  ticket: string | null;
};

function rethrowDriveError(error: unknown): never {
  if (error instanceof DriveRejectedError) {
    if (error.status === 403 || error.status === 429) deny(429);
    deny(502);
  }
  throw error;
}

function activateStatement(e: Bindings, fileId: string, ticket: string | null, driveId: string) {
  return e.DB.prepare(
    `UPDATE assets SET status='active',claimed=NULL,ticket=NULL,uri=NULL,drive=?,offset=size
     WHERE id=? AND ticket IS ? AND status IN ('uploading','finalizing')`,
  ).bind(driveId, fileId, ticket);
}

function purgeStatements(e: Bindings, assetId: string, ticket: string) {
  return [
    e.DB.prepare("DELETE FROM library_entries WHERE asset_id=?").bind(assetId),
    e.DB.prepare("UPDATE members SET avatar=NULL WHERE avatar=?").bind(assetId),
    e.DB.prepare(
      `UPDATE assets SET status='purged',drive=NULL,claimed=NULL,ticket=NULL
       WHERE id=? AND ticket=? AND status='purging'`,
    ).bind(assetId, ticket),
  ];
}

// A confirmed Drive write already has a durable intent; defer D1 failures to scheduled recovery.
async function commitOrDeferRecovery(
  runWork: () => Promise<unknown>,
  key: string,
  unlock?: D1PreparedStatement,
) {
  try {
    await runWork();
  } catch {
    console.error({ event: "drive_pending", id: key });
    await unlock?.run().catch(() => console.error({ event: "upload_locked", id: key }));
  }
}

export async function startUpload(
  c: C,
  input: { name: string; size: number; mime: string },
): Promise<{ id: string }> {
  if (input.size > Number(c.env.MAX_BYTES)) deny(413);
  const key = id();
  let uri: string;
  try {
    uri = await startResumableUpload(
      c.env,
      key,
      input.name,
      input.mime,
      input.size,
      c.env.DRIVE_ROOT,
    );
  } catch (error) {
    rethrowDriveError(error);
  }
  await sql(
    c,
    `INSERT INTO assets(id,uploader,name,size,mime,uri,created)
     VALUES(?,?,?,?,?,?,?)`,
    key,
    c.var.member.id,
    input.name,
    input.size,
    input.mime,
    uri,
    now(),
  ).run();
  return { id: key };
}

function parseChunkRange(c: C, file: AssetRecord, probe: boolean) {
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
    ) {
      deny(400);
    }
  }
  const final = !probe && range.endsWith(`-${file.size - 1}/${file.size}`);
  return { range, final };
}

async function sendChunk(c: C, file: AssetRecord, ticket: string, probe: boolean, range: string) {
  if (!file.uri) deny(409);
  const release = sql(
    c,
    "UPDATE assets SET status='uploading',ticket=NULL,claimed=NULL WHERE id=? AND ticket=?",
    file.id,
    ticket,
  );
  let response: Response;
  try {
    response = await driveFetch(c.env, file.uri, {
      method: "PUT",
      headers: { "Content-Range": range, "Content-Type": file.mime },
      body: probe ? new Uint8Array() : c.req.raw.body,
    });
  } catch (error) {
    if (!probe && error instanceof DriveRejectedError) await release.run();
    rethrowDriveError(error);
  }
  if (response.status === 308) {
    const received = response.headers.get("Range");
    const offset = received ? Number(received.split("-")[1]) + 1 : 0;
    return {
      offset,
      save: sql(
        c,
        `UPDATE assets SET offset=max(offset,?),status='uploading',claimed=NULL,ticket=NULL
         WHERE id=? AND ticket=? AND status IN ('uploading','finalizing')`,
        offset,
        file.id,
        ticket,
      ),
    };
  }
  if (!response.ok) deny(502);
  const data = await response.json<{ id?: string }>();
  if (!data.id) deny(502);
  return { offset: file.size, save: activateStatement(c.env, file.id, ticket, data.id) };
}

export async function transferChunk(c: C, assetId: string, probe: boolean) {
  const file = await sql(
    c,
    "SELECT * FROM assets WHERE id=? AND uploader=?",
    assetId,
    c.var.member.id,
  ).first<AssetRecord>();
  if (!file) deny(404);
  if (file.status === "active") return { offset: file.size, id: assetId };
  // A probe owns its own ticket and may only replace an expired transfer.
  if (file.ticket && (!probe || !file.claimed || file.claimed >= now() - 3600)) deny(409);

  const done = { offset: file.size, id: assetId };
  if (file.status === "finalizing") {
    const driveId = await locateAsset(c.env, file.id, c.env.DRIVE_ROOT);
    if (driveId) {
      await commitOrDeferRecovery(
        () => activateStatement(c.env, file.id, file.ticket, driveId).run(),
        file.id,
      );
      return done;
    }
    if (!probe) deny(409);
  } else if (file.status !== "uploading") {
    deny(409);
  }

  const { range, final } = parseChunkRange(c, file, probe);
  const ticket = id();
  const claim = await sql(
    c,
    `UPDATE assets SET claimed=?,ticket=?,status=?
     WHERE id=? AND status=? AND ticket IS ? AND offset=?`,
    now(),
    ticket,
    final ? "finalizing" : file.status,
    assetId,
    file.status,
    file.ticket,
    file.offset,
  ).run();
  if (!claim.meta.changes) deny(409);

  const unlock = sql(c, "UPDATE assets SET ticket=NULL WHERE id=? AND ticket=?", assetId, ticket);
  try {
    const { offset, save } = await sendChunk(c, file, ticket, probe, range);
    await commitOrDeferRecovery(() => save.run(), file.id, unlock);
    return offset === file.size ? done : { offset };
  } catch (error) {
    await unlock.run();
    throw error;
  }
}

export async function streamAsset(c: C, assetId: string) {
  const file = await sql(
    c,
    "SELECT * FROM assets WHERE id=? AND status='active'",
    assetId,
  ).first<AssetRecord>();
  if (!file?.drive) deny(404);
  try {
    const r = await streamDriveFile(c.env, file.drive, c.req.header("Range"));
    return streamMediaResponse(r, file.mime, file.name, c.req.query("download") !== undefined);
  } catch (error) {
    rethrowDriveError(error);
  }
}

export async function purgeAsset(c: C, assetId: string) {
  const file = await sql(
    c,
    "SELECT * FROM assets WHERE id=? AND status!='purged'",
    assetId,
  ).first<AssetRecord>();
  if (!file) deny(404);
  if (file.status !== "active" || !file.drive) deny(409);

  const ticket = id();
  const claim = await sql(
    c,
    `UPDATE assets SET status='purging',ticket=?,claimed=?,attempted=0
     WHERE id=? AND status='active'`,
    ticket,
    now(),
    assetId,
  ).run();
  if (!claim.meta.changes) deny(409);

  try {
    await deleteDriveFile(c.env, file.drive);
  } catch (error) {
    if (error instanceof DriveRejectedError) {
      await sql(
        c,
        "UPDATE assets SET status='active',claimed=NULL,ticket=NULL WHERE id=? AND ticket=?",
        assetId,
        ticket,
      ).run();
    }
    rethrowDriveError(error);
  }
  await commitOrDeferRecovery(
    () => c.env.DB.batch(purgeStatements(c.env, assetId, ticket)),
    assetId,
  );
}

export async function reconcileStorage(e: Bindings) {
  const failures: unknown[] = [];
  async function attempt(key: string, work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      console.error({ event: "drive_recovery_failed", id: key });
      failures.push(error);
    }
  }

  // Converge interrupted explicit admin purges forward: retry idempotent DELETE until 404 confirms removal.
  const stalePurges = await e.DB.prepare(
    `UPDATE assets SET attempted=(SELECT coalesce(max(attempted),0)+1 FROM assets)
     WHERE id IN (SELECT id FROM assets WHERE status='purging' AND claimed<? ORDER BY attempted,claimed,id LIMIT 50)
     RETURNING id,drive,ticket`,
  )
    .bind(now() - 3600)
    .all<{ id: string; drive: string; ticket: string }>();

  for (const file of stalePurges.results) {
    await attempt(file.id, async () => {
      await deleteDriveFile(e, file.drive);
      if (await checkDriveFileExists(e, file.drive)) {
        throw Error("Drive object survived purge retry");
      }
      await e.DB.batch(purgeStatements(e, file.id, file.ticket));
    });
  }

  const expiry = now() - 604800;
  const staleUploads = await e.DB.prepare(
    `UPDATE assets SET attempted=(SELECT coalesce(max(attempted),0)+1 FROM assets)
     WHERE id IN (SELECT id FROM assets WHERE status IN ('uploading','finalizing')
       AND (claimed<? OR (claimed IS NULL AND created<?))
       ORDER BY attempted,created,id LIMIT 50)
     RETURNING id,ticket,created,claimed`,
  )
    .bind(now() - 3600, expiry)
    .all<{ id: string; ticket: string | null; created: number; claimed: number | null }>();

  for (const file of staleUploads.results) {
    await attempt(file.id, async () => {
      const driveId = await locateAsset(e, file.id, e.DRIVE_ROOT);
      if (driveId) {
        await activateStatement(e, file.id, file.ticket, driveId).run();
      } else if (file.created < expiry) {
        await e.DB.prepare(
          "DELETE FROM assets WHERE id=? AND ticket IS ? AND claimed IS ? AND status IN ('uploading','finalizing')",
        )
          .bind(file.id, file.ticket, file.claimed)
          .run();
      } else {
        await e.DB.prepare(
          "UPDATE assets SET status='uploading',ticket=NULL,claimed=NULL WHERE id=? AND ticket IS ? AND claimed IS ? AND status IN ('uploading','finalizing')",
        )
          .bind(file.id, file.ticket, file.claimed)
          .run();
      }
    });
  }

  if (failures.length) throw new AggregateError(failures, "Incomplete Drive recovery");
}
