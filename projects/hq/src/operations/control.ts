import type { Env } from "../../cloudflare.config.ts";
import { transact } from "../database.ts";
import { inspectLedger, OperatorError, reconcile } from "../ledger.ts";
import { deactivateBy } from "../members.ts";
import type { Audit } from "../records.ts";

export { OperatorError };

export type Query = (sql: string, params: string[]) => Promise<Record<string, unknown>[]>;
export type Readable = Pick<Env, "DB"> | Query;

export async function query<T>(source: Readable, sql: string, params: string[]) {
  if (typeof source === "function") return (await source(sql, params)) as T[];
  return (
    await source.DB.prepare(sql)
      .bind(...params)
      .all<T>()
  ).results;
}

export async function audit(source: Readable, after = 0) {
  const rows = await query<{ data: string }>(
    source,
    `SELECT data FROM records WHERE until IS NULL AND kind='audit' AND since>?
 ORDER BY since,rowid`,
    [String(after)],
  );
  return rows.map((row) => JSON.parse(row.data) as Audit);
}

export async function pause(source: Readable, { incident }: { incident: string }) {
  const [row] = await query<{ epoch: number }>(
    source,
    "UPDATE gate SET closed=1,incident=?,epoch=epoch+1,proof=NULL WHERE id=1 AND closed=0 RETURNING epoch",
    [incident],
  );
  if (!row) throw new OperatorError("Already paused. Inspect the pending incident.");
  return row;
}

export async function closed(env: Env) {
  return (await env.DB.prepare("SELECT closed FROM gate WHERE id=1").first<number>("closed")) !== 0;
}

export async function gate(env: Env) {
  const result = await env.DB.prepare(
    "SELECT incident,epoch,proof,restoreUntil,installation,(SELECT max(seq) FROM revisions) AS revision FROM gate WHERE id=1 AND closed=1",
  ).first<{
    installation: string;
    incident: string;
    epoch: number;
    proof: string | null;
    restoreUntil: number | null;
    revision: number;
  }>();
  if (!result) throw new OperatorError("Pause both hosts before continuing.");
  return result;
}

export async function healthyLedger(env: Env) {
  const report = await inspectLedger(env);
  if (report.pending.length)
    throw new OperatorError(
      "Unresolved ledger intent " +
        report.pending[0].operation +
        ". Verify the original commit evidence before reopening.",
    );
  return report;
}

export async function seal(env: Env, epoch: number, revision: number, head: string | null) {
  const result = await env.DB.prepare(
    "UPDATE gate SET proof=? WHERE id=1 AND closed=1 AND epoch=? AND (SELECT max(seq) FROM revisions)=?",
  )
    .bind(JSON.stringify({ head, revision }), epoch, revision)
    .run();
  if (!result.meta.changes)
    throw new OperatorError("Competing recovery. Recheck the current database.");
}

export async function reopen(env: Env) {
  const paused = await gate(env);
  if (!paused.proof)
    throw new OperatorError(
      "Missing revocation evidence. Complete the incident or recovery checks first.",
    );
  const proof = JSON.parse(paused.proof);
  const ledger = await healthyLedger(env);
  if (proof.head !== (ledger.tip?.hash ?? null))
    throw new OperatorError("Ledger changed. Repeat recovery checks.");
  if (paused.restoreUntil !== null && Date.now() >= paused.restoreUntil)
    throw new OperatorError("Unproven Trash expiry coverage. Restore a newer recovery point.");
  const result = await env.DB.prepare(
    "UPDATE gate SET closed=0,epoch=epoch+1,incident=NULL,proof=NULL,restoreUntil=NULL WHERE id=1 AND closed=1 AND epoch=? AND proof=? AND (SELECT max(seq) FROM revisions)=?",
  )
    .bind(paused.epoch, paused.proof, proof.revision)
    .run();
  if (!result.meta.changes) throw new OperatorError("Database changed. Repeat recovery checks.");
}

export async function revokeIncident(
  env: Env,
  { orgAdmin, verified }: { orgAdmin: string; verified: boolean },
) {
  const { incident, epoch } = await gate(env);
  if (!verified) throw new OperatorError("Verify the active Org Admin over an independent route.");
  await transact(
    env,
    async (tx) => {
      const actor = await tx.get("member", orgAdmin);
      if (!actor?.active || !actor.orgAdmin) throw new OperatorError("Active Org Admin required.");
      const target = await tx.get("member", incident);
      if (!target) throw new OperatorError("Check the incident Member identifier.");
      if (target.active) await deactivateBy(tx, actor, incident);
    },
    true,
  );
  await reconcile(env);
  const ledger = await healthyLedger(env);
  const match = ledger.committed.findLast((row) =>
    row.effects.some((e) => e.kind === "deactivate" && e.subject === incident),
  );
  const state = await gate(env);
  const affected = await transact(env, (tx) => tx.get("member", incident), true);
  if (!match || affected?.active !== false)
    throw new OperatorError(
      "Missing revocation evidence. Reconcile against the authoritative database.",
    );
  await seal(env, epoch, state.revision, ledger.tip?.hash ?? null);
  return { subject: incident, revision: match.revision };
}
