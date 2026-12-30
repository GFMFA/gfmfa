import type { Env } from "../../cloudflare.config.ts";
import { SCHEMA_VERSION } from "../database.ts";
import type { Audit } from "../records.ts";

export class OperatorError extends Error {}

export type Query = (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
export type Readable = Pick<Env, "DB"> | Query;

export async function query<T>(source: Readable, sql: string, params: unknown[] = []) {
  if (typeof source === "function") return (await source(sql, params)) as T[];
  return (
    await source.DB.prepare(sql)
      .bind(...params)
      .all<T>()
  ).results;
}

export async function status(source: Readable) {
  const [row] = await query<{
    installation: string;
    schema_version: number;
    closed: number;
    epoch: number;
    incident: string | null;
    audit_seq: number | null;
  }>(
    source,
    `SELECT installation, schema_version, closed, epoch, incident,
     (SELECT max(seq) FROM audit_log) AS audit_seq
     FROM installation WHERE id = 1`,
  );
  if (!row) throw new OperatorError("Missing installation metadata. Check D1 migrations.");
  if (row.schema_version !== SCHEMA_VERSION) {
    throw new OperatorError(
      `Incompatible D1 schema version ${row.schema_version}. Expected ${SCHEMA_VERSION}.`,
    );
  }
  return {
    installation: row.installation,
    schemaVersion: row.schema_version,
    paused: Boolean(row.closed),
    incident: row.incident,
    epoch: row.epoch,
    auditSeq: row.audit_seq ?? 0,
  };
}

export async function audit(source: Readable, after = 0) {
  const rows = await query<{
    seq: number;
    id: string;
    actor_id: string;
    action: string;
    target_id: string;
    space_id: string | null;
    at: number;
  }>(
    source,
    `SELECT seq, id, actor_id, action, target_id, space_id, at
     FROM audit_log WHERE seq > ? ORDER BY seq`,
    [after],
  );
  return rows.map(
    (row): Audit => ({
      id: row.id,
      actor: row.actor_id,
      action: row.action,
      target: row.target_id,
      space: row.space_id ?? undefined,
      revision: row.seq,
      at: row.at,
    }),
  );
}

export async function pause(source: Readable, { incident }: { incident: string }) {
  const [row] = await query<{ epoch: number }>(
    source,
    `UPDATE installation
     SET closed = 1, incident = ?, epoch = epoch + 1
     WHERE id = 1 AND schema_version = ? AND closed = 0
     RETURNING epoch`,
    [incident, SCHEMA_VERSION],
  );
  if (!row) throw new OperatorError("Already paused or schema incompatible. Inspect status first.");
  return row;
}

export async function reopen(source: Readable) {
  const [row] = await query<{ epoch: number }>(
    source,
    `UPDATE installation
     SET closed = 0, incident = NULL, epoch = epoch + 1
     WHERE id = 1 AND schema_version = ? AND closed = 1
     RETURNING epoch`,
    [SCHEMA_VERSION],
  );
  if (!row) throw new OperatorError("Installation is not paused or schema is incompatible.");
  return row;
}

export async function closed(env: Pick<Env, "DB">) {
  const row = await env.DB.prepare("SELECT schema_version, closed FROM installation WHERE id = 1")
    .first<{ schema_version: number; closed: number }>()
    .catch(() => null);
  return !row || row.schema_version !== SCHEMA_VERSION || row.closed !== 0;
}

export async function requirePaused(env: Pick<Env, "DB">) {
  const row = await env.DB.prepare(
    "SELECT installation, schema_version, closed, epoch, incident FROM installation WHERE id = 1",
  )
    .first<{
      installation: string;
      schema_version: number;
      closed: number;
      epoch: number;
      incident: string | null;
    }>()
    .catch(() => null);
  if (!row || row.schema_version !== SCHEMA_VERSION) {
    throw new OperatorError("Missing or incompatible installation metadata. Check D1 migrations.");
  }
  if (row.closed !== 1) throw new OperatorError("Pause the installation before continuing.");
  return row;
}
