import { type Bindings, deny, id, now } from "./core.ts";
import { commit, drive, files, locate } from "./drive.ts";

type Placement = { id: string; folder_id: string | null; status: string; drive: string };
type Pending = Placement & { ticket: string; target: string | null };
type Status = "active" | "trashed" | "purged";
function settle(e: Bindings, file: Pending, status: Status, folder: string | null) {
  return e.DB.prepare(`UPDATE assets SET status=?,folder_id=?,claimed=NULL,ticket=NULL,target=NULL,
    orphan=?,drive=? WHERE id=? AND ticket=?`).bind(
    status,
    folder,
    status === "active" && !folder ? now() : null,
    status === "purged" ? null : file.drive,
    file.id,
    file.ticket,
  );
}

export const unheld =
  "folder_id IS NULL AND NOT EXISTS(SELECT 1 FROM members WHERE avatar=assets.id AND status='active') AND NOT EXISTS(SELECT 1 FROM refs WHERE asset=assets.id)";
export const stable = "(SELECT version FROM revisions WHERE id=1)=?";

export async function transition(
  e: Bindings,
  file: Placement,
  intent:
    | { status: "moving" | "restoring"; from: string; to: string; target: string | null }
    | { status: "trashing"; cutoff: number; version: number }
    | { status: "purging" },
) {
  const ticket = id();
  const target = "target" in intent ? intent.target : null;
  const pending = { ...file, status: intent.status, ticket, target };
  const trash = intent.status === "trashing";
  const check = trash ? " AND orphan<? AND " + unheld + " AND " + stable : "";
  const claim = await e.DB.prepare(
    `UPDATE assets SET status=?,target=?,ticket=?,claimed=?
      WHERE id=? AND status=? AND folder_id IS ?` + check,
  )
    .bind(
      intent.status,
      target,
      ticket,
      now(),
      file.id,
      file.status,
      file.folder_id,
      ...(trash ? [intent.cutoff, intent.version] : []),
    )
    .run();
  if (!claim.meta.changes) {
    if (trash) return;
    deny(409);
  }
  const rollback = e.DB.prepare(
    "UPDATE assets SET status=?,target=NULL,claimed=NULL,ticket=NULL WHERE id=? AND ticket=?",
  ).bind(file.status, file.id, ticket);
  const url = files + "/" + file.drive;
  if (intent.status === "purging") {
    await drive(e, url, { method: "DELETE" }, rollback);
    return commit(settle(e, pending, "purged", null), file.id);
  }
  const restore = intent.status === "restoring";
  const params =
    !trash && intent.from !== intent.to
      ? "?" + new URLSearchParams({ addParents: intent.to, removeParents: intent.from })
      : "";
  const finish = settle(e, pending, trash ? "trashed" : "active", target);
  // Root placement and inline-only storage share one physical Drive parent.
  if (!params && !trash && !restore) {
    await finish.run().catch(async (error) => {
      await rollback.run();
      throw error;
    });
    return;
  }
  await drive(
    e,
    url + params,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(trash || restore ? { trashed: trash } : {}),
    },
    rollback,
  );
  await commit(finish, file.id);
}
async function recoverChange(e: Bindings, file: Pending) {
  const response = await drive(
    e,
    files + "/" + file.drive + "?fields=trashed,parents",
    {},
    undefined,
    file.status === "purging",
  );
  if (response.status === 404) {
    await settle(e, file, "purged", null).run();
    return;
  }
  const { trashed, parents } = await response.json<{ trashed: boolean; parents: string[] }>();
  if (typeof trashed !== "boolean" || parents?.length !== 1) throw Error("Unknown Drive state");
  let folder: string | null;
  if (parents[0] === e.DRIVE_ROOT) {
    const placement = trashed ? file.folder_id : file.target;
    folder =
      placement === "root" || (placement !== null && file.folder_id === "root") ? "root" : null;
  } else {
    folder = await e.DB.prepare("SELECT id FROM folders WHERE drive=? AND status='active'")
      .bind(parents[0])
      .first<string>("id");
    if (!folder) throw Error("Unknown Drive parent");
  }
  await settle(e, file, trashed ? "trashed" : "active", folder).run();
}
async function recoverChanges(
  e: Bindings,
  attempt: (id: string, work: () => Promise<void>) => Promise<void>,
) {
  const rows = await e.DB.prepare(`SELECT id,drive,status,folder_id,target,ticket FROM assets
    WHERE status IN ('moving','restoring','trashing','purging') AND claimed<? ORDER BY claimed LIMIT 50`)
    .bind(now() - 3600)
    .all<Pending>();
  for (const file of rows.results) await attempt(file.id, () => recoverChange(e, file));
}
type Upload = { id: string; ticket: string | null };
export function activate(e: Bindings, file: Upload, drive: string) {
  return e.DB.prepare(`UPDATE assets SET status='active',claimed=NULL,ticket=NULL,uri=NULL,drive=?,offset=size,orphan=?
    WHERE id=? AND ticket IS ? AND status IN ('uploading','finalizing')`).bind(
    drive,
    now(),
    file.id,
    file.ticket,
  );
}
export function linkFolder(e: Bindings, key: string, drive: string) {
  return e.DB.prepare(
    "UPDATE folders SET status='active',drive=?,claimed=NULL WHERE id=? AND status='creating'",
  ).bind(drive, key);
}
export async function recoverDrive(e: Bindings) {
  const failures: unknown[] = [];
  async function attempt(key: string, work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      console.error({ event: "drive_recovery_failed", id: key });
      failures.push(error);
    }
  }
  await recoverChanges(e, attempt);
  const expiry = now() - 604800;
  const folders = await e.DB.prepare(
    "SELECT id,claimed FROM folders WHERE status='creating' AND claimed<? ORDER BY claimed LIMIT 50",
  )
    .bind(now() - 3600)
    .all<{ id: string; claimed: number }>();
  for (const folder of folders.results)
    await attempt(folder.id, async () => {
      const found = await locate(e, folder.id);
      if (found) await linkFolder(e, folder.id, found).run();
      else if (folder.claimed < expiry)
        await e.DB.prepare("DELETE FROM folders WHERE id=? AND status='creating'")
          .bind(folder.id)
          .run();
    });
  const pending =
    await e.DB.prepare(`SELECT id,ticket,orphan FROM assets WHERE status IN ('uploading','finalizing')
    AND (claimed<? OR (claimed IS NULL AND orphan<?)) ORDER BY orphan LIMIT 50`)
      .bind(now() - 3600, expiry)
      .all<Upload & { orphan: number }>();
  for (const file of pending.results)
    await attempt(file.id, async () => {
      const drive = await locate(e, file.id);
      if (drive) await activate(e, file, drive).run();
      else if (file.orphan < expiry)
        await e.DB.prepare(
          "DELETE FROM assets WHERE id=? AND ticket IS ? AND status IN ('uploading','finalizing')",
        )
          .bind(file.id, file.ticket)
          .run();
      else
        await e.DB.prepare(
          "UPDATE assets SET status='uploading',ticket=NULL,claimed=NULL WHERE id=? AND ticket=?",
        )
          .bind(file.id, file.ticket)
          .run();
    });
  if (failures.length) throw new AggregateError(failures, "Incomplete Drive recovery");
}
