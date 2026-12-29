import type { Env } from "../../cloudflare.config.ts";
import { transact } from "../database.ts";
import { checksum, type Head, inspectLedger } from "../ledger.ts";
import type { Records } from "../records.ts";
import { opaque } from "../secrets.ts";
import { OperatorError } from "./error.ts";
import { query, type Readable } from "./query.ts";

export type Group = "identity" | "binary" | "audit" | "content";
export interface Part {
  key: string;
  hash: string;
  count: number;
  group: Group;
}
export interface Manifest {
  version: 1;
  installation: string;
  id: string;
  cutoff: string;
  at: string;
  head: Head | null;
  unresolved: string[];
  counts: Record<Group, number>;
  parts: Part[];
}
export interface Snapshot {
  id: string;
  key: string;
  hash: string;
  at: number;
  cutoff: number;
}
export interface Stored {
  kind: keyof Records;
  id: string;
  since: string;
  data: Record<string, unknown>;
}

export async function snapshots(source: Readable) {
  const rows = await query<Omit<Snapshot, "key">>(
    source,
    "SELECT id,at,cutoff,hash FROM snapshots WHERE state='ready' AND (expiry IS NULL OR expiry>?) ORDER BY at DESC",
    [String(Date.now())],
  );
  return rows.map((row) => ({ ...row, key: `snapshots/${row.id}/manifest.json` }));
}

const groups: Record<Group, (keyof Records)[]> = {
  identity: ["member"],
  audit: ["audit"],
  binary: ["physical", "handle", "redacted"],
  content: [
    "entry",
    "post",
    "space",
    "item",
    "notice",
    "read",
    "alert",
    "reaction",
    "anchor",
    "trash",
    "recycled",
    "edition",
    "copy",
    "submission",
  ],
};
const sections = Object.keys(groups) as Group[];
export function verifyCounts(info: Manifest) {
  const counts: Record<Group, number> = { identity: 0, binary: 0, content: 0, audit: 0 };
  const keys = new Set<string>();
  for (const part of info.parts) {
    if (
      !sections.includes(part.group) ||
      keys.has(part.key) ||
      !Number.isSafeInteger(part.count) ||
      part.count <= 0
    ) {
      throw new OperatorError("Invalid snapshot part. Inspect the original backup.");
    }
    keys.add(part.key);
    counts[part.group] += part.count;
  }
  if (
    !counts.identity ||
    !counts.content ||
    !counts.audit ||
    sections.some((group) => counts[group] !== info.counts?.[group])
  ) {
    throw new OperatorError(
      "Incomplete snapshot. Compare section counts with the source at cutoff.",
    );
  }
}

const numbers = [
  "bytes",
  "created",
  "edited",
  "at",
  "expires",
  "archived",
  "orphaned",
  "activation",
  "published",
  "quietThrough",
  "reactionsThrough",
  "revision",
  "through",
  "activity",
  "pinned",
];

function encode(row: { kind: keyof Records; id: string; since: string; data: string }): Stored {
  const data = JSON.parse(row.data);
  for (const field of numbers)
    if (typeof data[field] === "number") data[field] = String(data[field]);
  return { ...row, data };
}

export function decode(row: Stored) {
  const data = { ...row.data };
  for (const field of numbers)
    if (typeof data[field] === "string") data[field] = Number(data[field]);
  return { ...row, since: Number(row.since), data };
}

async function writePart(env: Env, info: Manifest, group: Group, batch: Stored[]) {
  const key = `snapshots/${info.id}/${group}-${info.parts.length}.json`;
  const text = JSON.stringify(batch);
  const hash = await checksum(text);
  await env.VAULT.put(key, text);
  info.parts.push({ key, hash, group, count: batch.length });
}

async function exportGroup(env: Env, info: Manifest, group: Group) {
  const cutoff = Number(info.cutoff);
  const filter = `kind IN (SELECT value FROM json_each(?)) AND since<=? AND (until IS NULL OR until>?)
   AND NOT (kind='handle' AND json_extract(data,'$.kind')='draft')`;
  const kinds = JSON.stringify(groups[group]);
  let start = 0;
  while (true) {
    const sizes = await env.DB.prepare(
      `SELECT rowid AS n,length(CAST(data AS BLOB)) AS len FROM records WHERE rowid>? AND ${filter} ORDER BY rowid LIMIT 512`,
    )
      .bind(start, kinds, cutoff, cutoff)
      .all<{ n: number; len: number }>();
    if (!sizes.results.length) break;
    let bytes = 0;
    let end = start;
    for (const row of sizes.results) {
      if (bytes + row.len > 1500000 && bytes) break;
      bytes += row.len;
      end = row.n;
    }
    const rows = await env.DB.prepare(
      `SELECT kind,id,CAST(since AS TEXT) AS since,data FROM records WHERE rowid>? AND rowid<=? AND ${filter} ORDER BY rowid`,
    )
      .bind(start, end, kinds, cutoff, cutoff)
      .all<{ kind: keyof Records; id: string; since: string; data: string }>();
    await writePart(env, info, group, rows.results.map(encode));
    start = end;
  }
}

export async function readPart(env: Env, part: Part): Promise<Stored[]> {
  const text = await (await env.VAULT.get(part.key))?.text();
  if (!text || (await checksum(text)) !== part.hash)
    throw new OperatorError("Missing or damaged snapshot part. Select a verified backup.");
  const records = JSON.parse(text);
  if (!Array.isArray(records) || records.length !== part.count)
    throw new OperatorError("Snapshot row count mismatch. Keep the hosts closed.");
  if (records.some((row) => !groups[part.group].includes(row.kind)))
    throw new OperatorError("Unexpected record in backup section.");
  return records;
}

export async function snapshot(env: Env, time = Date.now(), daily = false) {
  const draft = await transact(env, async (tx) => {
    if (!(await tx.get("space", "commons"))) return;
    if (
      daily &&
      (await tx
        .sql(
          "SELECT id FROM snapshots WHERE (state='ready' AND at>=?) OR (state='building' AND at>?) LIMIT 1",
          time - (time % 86400000),
          time - 900000,
        )
        .first())
    )
      return;
    tx.writes.push(
      tx.sql(
        "UPDATE snapshots SET state='retired' WHERE state='building' AND at<=?",
        time - 900000,
      ),
    );
    const row = await tx
      .sql(
        "SELECT min(json_extract(data,'$.expires')) AS expiry FROM current WHERE kind IN ('trash','recycled')",
      )
      .first<{ expiry: number | null }>();
    const expiry = row?.expiry ?? null;
    if (expiry !== null && expiry <= time)
      throw new OperatorError("Complete expired Trash cleanup before exporting.");
    const id = opaque();
    tx.writes.push(
      tx.sql(
        "INSERT INTO snapshots(id,at,cutoff,expiry,state) VALUES(?,?,?,?,'building')",
        id,
        time,
        tx.revision,
        expiry,
      ),
    );
    tx.writes.push(
      tx.sql(
        `INSERT INTO pins(physical,snapshot)
    SELECT DISTINCT json_extract(data,'$.physical'),? FROM current WHERE kind='handle' AND json_extract(data,'$.kind')!='draft'`,
        id,
      ),
    );
    const totals = await tx
      .sql(`SELECT kind,count(*) AS n FROM current
     WHERE NOT (kind='handle' AND json_extract(data,'$.kind')='draft') GROUP BY kind`)
      .all<{ kind: keyof Records; n: number }>();
    const counts: Record<Group, number> = { identity: 0, binary: 0, content: 0, audit: 0 };
    for (const { kind, n } of totals.results) {
      for (const section of sections) if (groups[section].includes(kind)) counts[section] += n;
    }
    const installation = await tx
      .sql("SELECT installation FROM gate WHERE id=1")
      .first<string>("installation");
    if (!installation) throw new OperatorError("Missing installation identifier.");
    return { id, at: String(time), cutoff: String(tx.revision), counts, installation };
  });
  if (!draft) return;
  const { tip, pending } = await inspectLedger(env);
  const info: Manifest = {
    version: 1,
    ...draft,
    head: tip,
    unresolved: pending.map((p) => p.operation),
    parts: [],
  };
  for (const section of sections) await exportGroup(env, info, section);
  verifyCounts(info);
  for (const part of info.parts) await readPart(env, part);
  const manifest = JSON.stringify(info);
  const key = `snapshots/${info.id}/manifest.json`;
  const hash = await checksum(manifest);
  await env.VAULT.put(key, manifest);
  const published = await transact(env, async (tx) => {
    const current = await tx
      .sql("SELECT state FROM snapshots WHERE id=?", info.id)
      .first<string>("state");
    if (current !== "building") return;
    tx.writes.push(
      tx.sql("UPDATE snapshots SET state='ready',hash=? WHERE id=?", hash, info.id),
      tx.sql("UPDATE snapshots SET state='retired' WHERE state='prior'"),
      tx.sql(
        `WITH daily AS (
  SELECT id,at,row_number() OVER(PARTITION BY at / 86400000 ORDER BY at DESC,cutoff DESC) AS rank
  FROM snapshots WHERE state='ready'
) UPDATE snapshots SET state='retired' WHERE state='ready'
  AND id NOT IN (SELECT id FROM daily WHERE rank=1 ORDER BY at DESC LIMIT 7)`,
      ),
    );
    return true;
  });
  if (!published) return;
  return { id: info.id, key, hash, at: time, cutoff: Number(info.cutoff) };
}

// A replacement database or an earlier bookmark cannot name every online
// snapshot. Keep those objects out of the catalog until a verified replacement
// publishes. A failed or skipped export cannot release them.
export async function holdPriorSnapshots(env: Env, epoch: number) {
  let cursor: string | undefined;
  do {
    const page = await env.VAULT.list({ prefix: "snapshots/", delimiter: "/", cursor });
    const ids = page.delimitedPrefixes.flatMap((prefix) => {
      const match = /^snapshots\/([a-f0-9-]{36})\/$/.exec(prefix);
      return match ? [match[1]] : [];
    });
    if (ids.length) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO snapshots(id,at,cutoff,state)
        SELECT value,0,0,'prior' FROM json_each(?)
        WHERE EXISTS (SELECT 1 FROM gate WHERE id=1 AND closed=1 AND epoch=?)`,
      )
        .bind(JSON.stringify(ids), epoch)
        .run();
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function retire(env: Env) {
  const { results } = await env.DB.prepare("SELECT id FROM snapshots WHERE state='retired'").all<{
    id: string;
  }>();
  for (const row of results) {
    const prefix = `snapshots/${row.id}/`;
    let files: R2Objects;
    do {
      files = await env.VAULT.list({ prefix, limit: 500 });
      if (files.objects.length) await env.VAULT.delete(files.objects.map((item) => item.key));
    } while (files.truncated);
    await transact(env, async (tx) => {
      tx.writes.push(tx.sql("DELETE FROM snapshots WHERE state='retired' AND id=?", row.id));
    });
  }
}
