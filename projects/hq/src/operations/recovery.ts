import type { Env } from "../../cloudflare.config.ts";
import { transact } from "../database.ts";
import { checksum, type Head, reconcile } from "../ledger.ts";
import { opaque } from "../secrets.ts";
import { expireTrash } from "../trash.ts";
import {
  decode,
  holdPriorSnapshots,
  type Manifest,
  readPart,
  type Snapshot,
  verifyCounts,
} from "./backup.ts";
import { closed, gate, healthyLedger, pause, seal } from "./control.ts";
import { OperatorError } from "./error.ts";
import { replay } from "./replay.ts";

interface Boundary {
  installation: string;
  at: number;
  revision: number;
  head: Head | null;
}

export async function checkpoint(env: Env) {
  const paused = await gate(env);
  if (paused.incident !== "transfer")
    throw new OperatorError("Fence the source for transfer first.");
  await reconcile(env);
  const { tip } = await healthyLedger(env);
  const proof = opaque();
  const boundary: Boundary = {
    installation: paused.installation,
    revision: paused.revision,
    head: tip,
    at: Date.now(),
  };
  await env.VAULT.put(`fences/${proof}`, JSON.stringify(boundary), {
    onlyIf: new Headers({ "If-None-Match": "*" }),
  });
  return proof;
}

async function verifyBoundary(env: Env, proof: string) {
  const evidence = await env.VAULT.get(`fences/${proof}`);
  if (!evidence)
    throw new OperatorError(
      "Missing isolation evidence. Obtain a checkpoint from the paused source.",
    );
  const boundary = await evidence.json<Boundary>();
  const ledger = await healthyLedger(env);
  if (
    boundary.head?.hash !== ledger.tip?.hash ||
    boundary.head?.position !== ledger.tip?.position
  ) {
    throw new OperatorError(
      "Latest ledger head differs from the checkpoint. Verify writer isolation.",
    );
  }
  return { boundary, ledger };
}

export async function manifest(env: Env, source: Snapshot) {
  const raw = await (await env.VAULT.get(source.key))?.text();
  if (!raw || (await checksum(raw)) !== source.hash)
    throw new OperatorError("Missing or damaged manifest. Supply the original digest.");
  const info: Manifest = JSON.parse(raw);
  if (
    info.version !== 1 ||
    source.id !== info.id ||
    Number(info.cutoff) !== source.cutoff ||
    Number(info.at) !== source.at
  ) {
    throw new OperatorError("Snapshot identity mismatch. Check the selected manifest.");
  }
  verifyCounts(info);
  for (const part of info.parts) await readPart(env, part);
  return info;
}

async function load(env: Env, info: Manifest, epoch: number, revision: number) {
  const db = env.DB;
  const guard = () =>
    db
      .prepare(
        "INSERT INTO revisions(seq,at) SELECT 0,0 WHERE NOT EXISTS(SELECT 1 FROM gate WHERE id=1 AND closed=1 AND epoch=?)",
      )
      .bind(epoch);
  for (const part of info.parts) {
    const data = (await readPart(env, part)).map(decode);
    const rows = JSON.stringify(data);
    await db.batch([
      guard(),
      db
        .prepare(
          "INSERT OR IGNORE INTO revisions(seq,at) SELECT DISTINCT json_extract(value,'$.since'),0 FROM json_each(?)",
        )
        .bind(rows),
      db
        .prepare(`INSERT INTO records(kind,id,since,data)
        SELECT json_extract(value,'$.kind'),json_extract(value,'$.id'),json_extract(value,'$.since'),json_extract(value,'$.data')
         FROM json_each(?)`)
        .bind(rows),
    ]);
  }
  await db.batch([
    guard(),
    db.prepare("INSERT OR IGNORE INTO revisions(seq,at) VALUES(?,?)").bind(revision, Date.now()),
  ]);
}

async function verifyIdentity(env: Env) {
  return transact(
    env,
    async (tx) => {
      const commons = await tx.get("space", "commons");
      const orgAdmins = await tx.list(
        "member",
        "json_extract(data,'$.orgAdmin') AND json_extract(data,'$.active')",
      );
      if (!commons?.commons || !orgAdmins.length)
        throw new OperatorError(
          "Missing bootstrap seal or active Org Admin. Recover the original evidence.",
        );
      const credential = await tx
        .sql(
          "SELECT id FROM current WHERE kind IN ('session','invitation','challenge','proof','media','grant','transfer') LIMIT 1",
        )
        .first();
      if (credential)
        throw new OperatorError(
          "Outstanding credentials. Invalidate the old credentials before reopening.",
        );
      if (orgAdmins.some((orgAdmin) => orgAdmin.email.includes("@"))) return;
      if (orgAdmins.length !== 1)
        throw new OperatorError(
          "No verified Org Admin. Recover a backup containing a known Org Admin binding.",
        );
      return orgAdmins[0].id;
    },
    true,
  );
}

function expiryLimit(at: number) {
  const now = Date.now();
  const until = at + 30 * 86400000;
  if (!Number.isSafeInteger(at) || at > now || now >= until) {
    throw new OperatorError(
      "Unproven Trash expiry coverage. Supply a newer snapshot from the last 30 days.",
    );
  }
  return until;
}

export async function restoreSnapshot(env: Env, source: Snapshot, proof: string) {
  const gateState = await gate(env);
  if (gateState.incident !== "restore" || gateState.revision !== 0)
    throw new OperatorError("Use an empty, isolated restore target.");
  const { boundary, ledger: confirmed } = await verifyBoundary(env, proof);
  const info = await manifest(env, source);
  const restoreUntil = expiryLimit(source.at);
  const position = info.head?.position ?? 0;
  if (info.head && confirmed.hashes.get(position) !== info.head.hash) {
    throw new OperatorError("Missing snapshot ledger watermark. Recover the original ledger.");
  }
  for (const id of info.unresolved) {
    const outcome = confirmed.outcomes.get(id);
    if (!outcome || outcome.intent > position || outcome.result <= position) {
      throw new OperatorError(
        "Unaccounted snapshot intent. Verify the original outcome before recovery.",
      );
    }
  }
  if (!boundary.installation || boundary.installation !== info.installation)
    throw new OperatorError("Different installation. Use a matching D1 and backup.");
  if (boundary.revision < source.cutoff)
    throw new OperatorError("Checkpoint precedes the backup. Obtain a newer boundary.");
  const claim = await env.DB.prepare(
    "UPDATE gate SET epoch=epoch+1,proof=NULL,incident='recovering',reconciled=NULL,installation=?,witness=?,restoreUntil=? WHERE closed=1 AND epoch=? AND (SELECT max(seq) FROM revisions)=0",
  )
    .bind(info.installation, JSON.stringify(boundary.head), restoreUntil, gateState.epoch)
    .run();
  if (!claim.meta.changes)
    throw new OperatorError("Another restore is in progress. Use a fresh target.");
  const epoch = gateState.epoch + 1;
  await load(env, info, epoch, boundary.revision);
  // Staging keys never come from the contents of the imported file.
  const staged = /^(cold\/[a-f0-9-]+\/)manifest\.json$/.exec(source.key);
  if (staged) {
    const keys = info.parts.map((_, index) => `${staged[1]}${index}.json`);
    keys.push(source.key);
    for (let i = 0; i < keys.length; i += 500) await env.VAULT.delete(keys.slice(i, i + 500));
  }
  return finish(env, epoch, proof, source.cutoff, confirmed);
}

async function finish(
  env: Env,
  epoch: number,
  proof: string,
  cutoff: number,
  confirmed: Awaited<ReturnType<typeof healthyLedger>>,
) {
  await holdPriorSnapshots(env, epoch);
  for (const event of confirmed.committed) {
    if (event.revision <= cutoff) continue;
    for (const effect of event.effects) await replay(env, epoch, effect, event.revision);
  }
  const { boundary: verified } = await verifyBoundary(env, proof);
  let batches = 0;
  while (await expireTrash(env, Date.now(), true)) batches++;
  const missing = await verifyIdentity(env);
  const ledger = await healthyLedger(env);
  const start = verified.head?.position ?? 0;
  const extra = ledger.committed.filter((row) => row.position > start);
  if ((ledger.tip?.position ?? 0) !== start + batches * 2 || extra.length !== batches) {
    throw new OperatorError("Unexpected ledger activity. Recheck isolation before proceeding.");
  }
  for (const row of extra) {
    const exists = await env.DB.prepare("SELECT 1 FROM revisions WHERE seq=? AND operation=?")
      .bind(row.revision, row.operation)
      .first();
    if (!exists) throw new OperatorError("Missing expiry evidence. Check for competing writers.");
  }
  const current = await gate(env);
  if (missing) {
    const changed = await env.DB.prepare(
      "UPDATE gate SET incident=? WHERE id=1 AND closed=1 AND epoch=? AND (SELECT max(seq) FROM revisions)=?",
    )
      .bind(missing, epoch, current.revision)
      .run();
    if (!changed.meta.changes)
      throw new OperatorError("Restore fence changed. Inspect competing writers.");
    return { needsRecovery: missing };
  }
  await seal(env, epoch, current.revision, ledger.tip?.hash ?? null);
}

export async function restoreBookmark(env: Env, proof: string) {
  if (env.MAINTENANCE !== "closed")
    throw new OperatorError(
      "Set deployment maintenance to closed on both origins before Time Travel.",
    );
  if (!(await closed(env))) await pause(env, { incident: "restore" });
  const prior = await gate(env);
  if (prior.incident !== "restore" && prior.incident !== "transfer")
    throw new OperatorError(
      "Earlier incident or partial restore. Use a fresh target or an earlier verified bookmark.",
    );
  const { boundary, ledger } = await verifyBoundary(env, proof);
  if (boundary.installation !== prior.installation || boundary.revision < prior.revision) {
    throw new OperatorError(
      "Bookmark does not match the installation or checkpoint. Check the original D1.",
    );
  }
  const db = env.DB;
  const at = await db
    .prepare("SELECT at FROM revisions WHERE seq=?")
    .bind(prior.revision)
    .first<number>("at");
  const restoreUntil = expiryLimit(at ?? 0);
  const epoch = prior.epoch + 1;
  await db.batch([
    db
      .prepare(
        "INSERT INTO revisions(seq,at) SELECT 0,0 WHERE NOT EXISTS (SELECT 1 FROM gate WHERE closed=1 AND epoch=?)",
      )
      .bind(prior.epoch),
    db
      .prepare(
        "UPDATE gate SET epoch=?,proof=NULL,incident='recovering',reconciled=NULL,witness=?,restoreUntil=? WHERE id=1",
      )
      .bind(epoch, JSON.stringify(boundary.head), restoreUntil),
    db.prepare(
      "DELETE FROM records WHERE kind IN ('session','invitation','challenge','proof','media','grant','transfer') OR (kind='handle' AND json_extract(data,'$.kind')='draft')",
    ),
    db.prepare("UPDATE snapshots SET state='prior' WHERE state='ready'"),
    db.prepare("UPDATE snapshots SET state='retired' WHERE state='building'"),
    db
      .prepare("INSERT OR IGNORE INTO revisions(seq,at) VALUES(?,?)")
      .bind(boundary.revision, Date.now()),
  ]);
  return finish(env, epoch, proof, prior.revision, ledger);
}
