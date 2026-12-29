import type { Env } from "../cloudflare.config.ts";
import { type Change, transact } from "./database.ts";
import { capacity, request } from "./google.ts";
import type { Physical } from "./records.ts";

const quarter = 900000;
const day = 86400000;

// A handle remains live while held by an edition or a Trash root. An upload
// which has not published yet is protected by its own lease.
const free = `NOT EXISTS (
 SELECT 1 FROM pins JOIN snapshots s ON s.id=pins.snapshot WHERE pins.physical=current.id AND s.state!='retired'
) AND NOT EXISTS (
 SELECT 1 FROM current h WHERE h.kind='handle' AND json_extract(h.data,'$.physical')=current.id
) AND NOT EXISTS (
 SELECT 1 FROM current l WHERE l.kind='transfer' AND json_extract(l.data,'$.physical')=current.id
 AND json_extract(l.data,'$.handle') IS NULL AND json_extract(l.data,'$.expires')>?
)`;

async function acquire(env: Env, time: number) {
  return transact(env, async (tx) => {
    const candidates = await tx.list(
      "physical",
      `(json_extract(data,'$.state')='live' OR json_extract(data,'$.expires')<=?)
    AND ${free} ORDER BY since LIMIT 24`,
      time,
      time,
    );
    const claims: Physical[] = [];
    for (const asset of candidates) {
      if (asset.state === "live" || asset.state === "leased") {
        tx.put("physical", { ...asset, state: "quarantine", expires: time + day });
      } else {
        const claim: Physical = {
          ...asset,
          state: "deleting",
          claim: asset.claim + 1,
          expires: time + quarter,
        };
        tx.put("physical", claim);
        claims.push(claim);
      }
    }
    return claims;
  });
}

async function held(tx: Change, claim: Physical, time: number) {
  const [asset] = await tx.list("physical", `id=? AND ${free}`, claim.id, time);
  return asset?.state === "deleting" && asset.claim === claim.claim;
}

async function credentialsHealthy(env: Env) {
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
    if (result?.ok || absent) {
      tx.put("physical", { ...claim, state: "deleted", expires: time + day, failures: 0 });
      return;
    }
    const failures = (claim.failures ?? 0) + 1;
    tx.put("physical", {
      ...claim,
      failures,
      expires: time + Math.min(day, quarter * 2 ** Math.min(failures, 7)),
    });
  });
}

// Edit history is a separate, live record. Old database versions serve only
// snapshot reads and later checks for which snapshots an erasure invalidates.
async function compact(tx: Change, time: number) {
  const rows = await tx
    .sql(
      `SELECT rowid AS n FROM records
    WHERE until IS NULL AND kind IN ('session','proof','challenge','grant','media')
      AND json_extract(data,'$.expires')<=?
    UNION ALL SELECT rowid AS n FROM records WHERE until IS NOT NULL
    AND (kind IN ('challenge','invitation','transfer') OR NOT EXISTS (
      SELECT 1 FROM snapshots WHERE state IN ('ready','building')
      AND cutoff>=records.since AND cutoff<records.until
    )) LIMIT 500`,
      time,
    )
    .all<{ n: number }>();
  if (rows.results.length) {
    tx.writes.push(
      tx.sql(
        "DELETE FROM records WHERE rowid IN (SELECT value FROM json_each(?))",
        JSON.stringify(rows.results.map((row) => row.n)),
      ),
    );
  }
}

async function releaseExpired(env: Env, time: number) {
  await transact(env, async (tx) => {
    await compact(tx, time);
    const rows = await tx
      .sql(
        `SELECT id FROM current WHERE kind='handle' AND json_extract(data,'$.kind')='draft'
   AND json_extract(data,'$.expires')<=? LIMIT 100`,
        time,
      )
      .all<{ id: string }>();
    if (!rows.results.length) return;
    const ids = JSON.stringify(rows.results.map((row) => row.id));
    tx.writes.push(
      tx.sql(
        "DELETE FROM records WHERE kind='handle' AND id IN (SELECT value FROM json_each(?))",
        ids,
      ),
      tx.sql(
        "DELETE FROM records WHERE kind='transfer' AND json_extract(data,'$.handle') IN (SELECT value FROM json_each(?))",
        ids,
      ),
    );
  });
}

export async function collect(env: Env, time: number) {
  await releaseExpired(env, time);
  const claims = await acquire(env, time);
  for (const claim of claims) await remove(env, claim, time);
}
