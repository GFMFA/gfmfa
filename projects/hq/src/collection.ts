import type { Env } from "../cloudflare.config.ts";
import { type Change, transact } from "./database.ts";
import { capacity, request } from "./google.ts";
import type { Physical } from "./records.ts";

const quarter = 900000;
const day = 86400000;

interface PhysicalRow {
  id: string;
  bytes: number;
  sha256: string;
  state: Physical["state"];
  claim: number;
  failures: number;
  expires_at: number;
  created_at: number;
}

function toPhysical(row: PhysicalRow): Physical {
  return {
    id: row.id,
    bytes: row.bytes,
    sha256: row.sha256,
    state: row.state,
    claim: row.claim,
    failures: row.failures,
    expires: row.expires_at,
    created: row.created_at,
  };
}

// Physical objects stay protected while referenced by any handle (live, edition, Trash,
// or active draft) or an unexpired upload transfer lease.
const UNREFERENCED_SQL = `NOT EXISTS (
  SELECT 1 FROM handles h WHERE h.physical_id = physical_objects.id
) AND NOT EXISTS (
  SELECT 1 FROM upload_transfers t
  WHERE t.physical_id = physical_objects.id AND t.handle_id IS NULL AND t.expires_at > ?
)`;

async function acquire(env: Env, time: number) {
  return transact(env, async (tx) => {
    const { results } = await tx
      .sql(
        `SELECT id, bytes, sha256, state, claim, failures, expires_at, created_at
         FROM physical_objects
         WHERE (state = 'live' OR expires_at <= ?) AND ${UNREFERENCED_SQL}
         ORDER BY created_at LIMIT 24`,
        time,
        time,
      )
      .all<PhysicalRow>();
    const claims: Physical[] = [];
    for (const row of results) {
      const asset = toPhysical(row);
      const nextClaim = asset.claim + 1;
      const nextExpires = time + quarter;
      tx.guard(
        `SELECT 1 FROM physical_objects
         WHERE id = ? AND state = ? AND claim = ? AND (state = 'live' OR expires_at <= ?) AND ${UNREFERENCED_SQL}`,
        asset.id,
        asset.state,
        asset.claim,
        time,
        time,
      );
      tx.writes.push(
        tx.sql(
          "UPDATE physical_objects SET state = 'deleting', claim = ?, expires_at = ? WHERE id = ?",
          nextClaim,
          nextExpires,
          asset.id,
        ),
      );
      claims.push({ ...asset, state: "deleting", claim: nextClaim, expires: nextExpires });
    }
    return claims;
  });
}

async function held(tx: Change, claim: Physical, time: number) {
  const row = await tx
    .sql(
      `SELECT 1 FROM physical_objects
       WHERE id = ? AND state = 'deleting' AND claim = ? AND ${UNREFERENCED_SQL}`,
      claim.id,
      claim.claim,
      time,
    )
    .first();
  return Boolean(row);
}

export async function credentialsHealthy(env: Env) {
  await capacity(env);
  const result = await request(
    env,
    "files/" +
      encodeURIComponent(env.DRIVE_ROOT) +
      "?fields=id,trashed,capabilities(canAddChildren)",
  );
  if (!result.ok) return false;
  const root = await result.json<{
    id: string;
    trashed: boolean;
    capabilities?: { canAddChildren: boolean };
  }>();
  return root.id === env.DRIVE_ROOT && !root.trashed && !!root.capabilities?.canAddChildren;
}

async function remove(env: Env, claim: Physical, time: number) {
  if (!(await transact(env, (tx) => held(tx, claim, time)))) return;
  const result = await request(env, `files/${encodeURIComponent(claim.id)}`, {
    method: "DELETE",
  }).catch(() => undefined);
  const absent = result?.status === 404 && (await credentialsHealthy(env).catch(() => false));
  await transact(env, async (tx) => {
    if (!(await held(tx, claim, time))) return;
    tx.guard(
      `SELECT 1 FROM physical_objects
       WHERE id = ? AND state = 'deleting' AND claim = ? AND ${UNREFERENCED_SQL}`,
      claim.id,
      claim.claim,
      time,
    );
    if (result?.ok || absent) {
      // Remove retired transfer rows referencing this physical object before deleting it.
      tx.writes.push(
        tx.sql(
          "DELETE FROM upload_transfers WHERE physical_id = ? AND (handle_id IS NOT NULL OR expires_at <= ?)",
          claim.id,
          time,
        ),
        tx.sql("DELETE FROM physical_objects WHERE id = ?", claim.id),
      );
      return;
    }
    const failures = claim.failures + 1;
    tx.writes.push(
      tx.sql(
        "UPDATE physical_objects SET failures = ?, expires_at = ? WHERE id = ?",
        failures,
        time + Math.min(day, quarter * 2 ** Math.min(failures, 7)),
        claim.id,
      ),
    );
  });
}

async function releaseExpired(env: Env, time: number) {
  await transact(env, async (tx) => {
    tx.writes.push(
      tx.sql("DELETE FROM sessions WHERE expires_at <= ?", time),
      tx.sql("DELETE FROM media_grants WHERE expires_at <= ?", time),
      tx.sql("DELETE FROM media_sessions WHERE expires_at <= ?", time),
      tx.sql("DELETE FROM challenges WHERE expires_at <= ?", time),
      tx.sql("DELETE FROM identity_proofs WHERE expires_at <= ?", time),
    );
    const { results } = await tx
      .sql("SELECT id FROM handles WHERE kind = 'draft' AND expires_at <= ? LIMIT 100", time)
      .all<{ id: string }>();
    if (!results.length) return;
    const ids = JSON.stringify(results.map((row) => row.id));
    tx.writes.push(
      tx.sql(
        `DELETE FROM upload_transfers
         WHERE handle_id IN (
           SELECT id FROM handles
           WHERE id IN (SELECT value FROM json_each(?)) AND kind = 'draft' AND expires_at <= ?
         )`,
        ids,
        time,
      ),
      tx.sql(
        "DELETE FROM handles WHERE id IN (SELECT value FROM json_each(?)) AND kind = 'draft' AND expires_at <= ?",
        ids,
        time,
      ),
    );
  });
}

export async function collect(env: Env, time: number) {
  await releaseExpired(env, time);
  const claims = await acquire(env, time);
  for (const claim of claims) await remove(env, claim, time);
}
