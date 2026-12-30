import type { Env } from "../../cloudflare.config.ts";
import { INSTALLATION_SQL, type InstallationRow, SCHEMA_VERSION } from "../database.ts";
import { checksum } from "../secrets.ts";
import { expireTrash } from "../trash.ts";
import { OperatorError, requirePaused } from "./control.ts";

// Durable tables in FK-parent-before-child topological order.
// Ephemeral tables (sessions, media_sessions, media_grants, invitations, challenges,
// identity_proofs, upload_transfers) and draft binary handles are intentionally excluded.
export const DURABLE_TABLES = [
  "members",
  "spaces",
  "space_members",
  "space_managers",
  "space_follows",
  "posts",
  "entries",
  "entry_anchors",
  "entry_editions",
  "reactions",
  "read_states",
  "alerts",
  "notices",
  "physical_objects",
  "handles",
  "drive_items",
  "trash_posts",
  "trash_items",
  "audit_log",
  "submissions",
  "copies",
  "redacted_uploads",
] as const;

export type DurableTable = (typeof DURABLE_TABLES)[number];

const TABLE_COLUMNS: Record<DurableTable, readonly string[]> = {
  members: [
    "id",
    "email",
    "real_name",
    "display_name",
    "bio",
    "contacts",
    "avatar_handle_id",
    "org_admin",
    "active",
    "activation_at",
    "profile_version",
    "auth_version",
    "updated_at",
    "read_updated_at",
    "name_keys",
  ],
  spaces: [
    "id",
    "name",
    "description",
    "is_commons",
    "is_private",
    "archived_at",
    "orphaned_at",
    "quiet_through",
    "created_at",
    "version",
    "state_version",
    "content_version",
    "drive_version",
    "updated_at",
  ],
  space_members: ["space_id", "member_id", "joined_at"],
  space_managers: ["space_id", "member_id"],
  space_follows: ["space_id", "member_id", "followed_at"],
  posts: [
    "id",
    "space_id",
    "created_at",
    "published_at",
    "activity_at",
    "last_seq",
    "locked",
    "pinned_at",
    "trashed",
    "quiet_through",
    "reactions_through",
    "updated_at",
  ],
  entries: [
    "id",
    "post_id",
    "space_id",
    "seq",
    "author_id",
    "reply_to_id",
    "title",
    "blocks",
    "summary",
    "lead",
    "meta",
    "created_at",
    "published_at",
    "edited_at",
    "updated_at",
    "version",
    "trashed",
    "quiet_through",
  ],
  entry_anchors: ["id", "post_id", "space_id", "seq", "reply_to_id", "created_at"],
  entry_editions: [
    "id",
    "entry_id",
    "post_id",
    "space_id",
    "seq",
    "author_id",
    "reply_to_id",
    "title",
    "blocks",
    "summary",
    "lead",
    "meta",
    "created_at",
    "published_at",
    "edited_at",
    "version",
    "archived_at",
  ],
  reactions: ["entry_id", "member_id", "symbol", "post_id", "space_id"],
  read_states: ["member_id", "post_id", "space_id", "through_at"],
  alerts: ["recipient_id", "entry_id", "post_id", "space_id", "seq", "mark", "created_at"],
  notices: ["id", "recipient_id", "kind", "space_id", "target_id", "reason", "mark", "created_at"],
  physical_objects: [
    "id",
    "bytes",
    "sha256",
    "state",
    "claim",
    "failures",
    "expires_at",
    "created_at",
  ],
  handles: [
    "id",
    "physical_id",
    "bytes",
    "name",
    "mime",
    "kind",
    "owner_id",
    "space_id",
    "post_id",
    "expires_at",
  ],
  drive_items: [
    "id",
    "space_id",
    "parent_id",
    "kind",
    "name",
    "handle_id",
    "bytes",
    "mime",
    "creator_id",
    "created_at",
    "removed_root_id",
    "version",
  ],
  trash_posts: [
    "id",
    "removal_id",
    "kind",
    "post_id",
    "space_id",
    "actor_id",
    "steward",
    "trashed_at",
    "expires_at",
  ],
  trash_items: [
    "id",
    "removal_id",
    "kind",
    "parent_id",
    "space_id",
    "actor_id",
    "steward",
    "trashed_at",
    "expires_at",
  ],
  audit_log: ["seq", "id", "actor_id", "action", "target_id", "space_id", "at"],
  submissions: ["id", "space_id", "post_id", "entry_id", "seq", "fingerprint", "redacted"],
  copies: ["id", "space_id", "file_id", "redacted"],
  redacted_uploads: ["upload_id"],
};

export interface BackupPayload {
  version: 2;
  schemaVersion: number;
  installation: string;
  date: string;
  at: number;
  auditSeqMax: number;
  counts: Record<DurableTable, number>;
  sha256: string;
  tables: Record<DurableTable, Record<string, unknown>[]>;
}

function snapshotDigestInput(data: Omit<BackupPayload, "sha256">) {
  return JSON.stringify({
    version: data.version,
    schemaVersion: data.schemaVersion,
    installation: data.installation,
    date: data.date,
    at: data.at,
    auditSeqMax: data.auditSeqMax,
    counts: data.counts,
    tables: data.tables,
  });
}

export interface BackupReceipt {
  key: string;
  date: string;
  at: number;
  bytes: number;
  sha256: string;
  counts: Record<DurableTable, number>;
}

export function backupKey(time: number) {
  const date = new Date(time).toISOString().slice(0, 10);
  return { date, key: `backups/${date}.json.gz` };
}

export async function gzipBytes(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzipText(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

function selectSql(table: DurableTable) {
  const cols = TABLE_COLUMNS[table].join(", ");
  if (table === "physical_objects") {
    return `SELECT ${cols} FROM physical_objects
      WHERE state != 'uploading'
        AND (
          EXISTS (SELECT 1 FROM handles h WHERE h.physical_id = physical_objects.id AND h.kind != 'draft')
          OR NOT EXISTS (SELECT 1 FROM handles h WHERE h.physical_id = physical_objects.id)
        )`;
  }
  if (table === "handles") return `SELECT ${cols} FROM handles WHERE kind != 'draft'`;
  if (table === "audit_log") return `SELECT ${cols} FROM audit_log ORDER BY seq`;
  return `SELECT ${cols} FROM ${table}`;
}

export async function backup(
  env: Pick<Env, "DB" | "VAULT">,
  time = Date.now(),
  daily = false,
): Promise<BackupReceipt | undefined> {
  const { date, key } = backupKey(time);
  if (daily) {
    const existing = await env.VAULT.head(key);
    if (existing) return undefined;
  }
  const stmts = [
    env.DB.prepare(INSTALLATION_SQL),
    env.DB.prepare(
      `SELECT max(
         coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'audit_log'), 0),
         coalesce((SELECT max(seq) FROM audit_log), 0)
       ) AS seq`,
    ),
    ...DURABLE_TABLES.map((table) => env.DB.prepare(selectSql(table))),
  ];
  const results = await env.DB.batch(stmts);
  const inst = results[0].results[0] as InstallationRow | undefined;
  if (!inst || inst.schema_version !== SCHEMA_VERSION) {
    throw new OperatorError("Missing or incompatible installation metadata.");
  }
  if (inst.incident === "restore-incomplete") {
    throw new OperatorError(
      "Cannot back up an incomplete restore. Provision a fresh D1 database and re-run restore.",
    );
  }
  const auditSeqMax = Number((results[1].results[0] as { seq: number } | undefined)?.seq ?? 0);
  const tables = {} as Record<DurableTable, Record<string, unknown>[]>;
  const counts = {} as Record<DurableTable, number>;
  for (let i = 0; i < DURABLE_TABLES.length; i++) {
    const table = DURABLE_TABLES[i];
    const rows = results[i + 2].results as Record<string, unknown>[];
    tables[table] = rows;
    counts[table] = rows.length;
  }
  if (!tables.spaces.some((s) => s.id === "commons") || !tables.members.length) {
    return undefined;
  }
  const body: Omit<BackupPayload, "sha256"> = {
    version: 2,
    schemaVersion: SCHEMA_VERSION,
    installation: inst.installation,
    date,
    at: time,
    auditSeqMax,
    counts,
    tables,
  };
  const sha256 = await checksum(snapshotDigestInput(body));
  const payload: BackupPayload = { ...body, sha256 };
  const compressed = await gzipBytes(JSON.stringify(payload));
  const putResult = await env.VAULT.put(key, compressed, {
    httpMetadata: { contentType: "application/gzip" },
    ...(daily ? { onlyIf: { etagDoesNotMatch: "*" } } : {}),
  });
  if (daily && !putResult) return undefined;
  return { key, date, at: time, bytes: compressed.byteLength, sha256, counts };
}

export async function verifySnapshot(bytes: Uint8Array): Promise<BackupPayload> {
  let parsed: unknown;
  try {
    const text = await gunzipText(bytes);
    parsed = JSON.parse(text);
  } catch {
    throw new OperatorError("Corrupted or unreadable gzipped JSON snapshot.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new OperatorError("Invalid snapshot envelope.");
  }
  const data = parsed as Partial<BackupPayload>;
  if (
    data.version !== 2 ||
    data.schemaVersion !== SCHEMA_VERSION ||
    typeof data.installation !== "string" ||
    !data.installation ||
    typeof data.date !== "string" ||
    typeof data.at !== "number" ||
    typeof data.auditSeqMax !== "number" ||
    !Number.isInteger(data.auditSeqMax) ||
    data.auditSeqMax < 0 ||
    typeof data.sha256 !== "string" ||
    !data.tables ||
    typeof data.tables !== "object" ||
    !data.counts ||
    typeof data.counts !== "object"
  ) {
    throw new OperatorError("Incompatible or incomplete snapshot header.");
  }
  for (const table of DURABLE_TABLES) {
    const rows = data.tables[table];
    if (!Array.isArray(rows) || rows.length !== data.counts[table]) {
      throw new OperatorError(`Snapshot table "${table}" is missing or count-mismatched.`);
    }
    const cols = TABLE_COLUMNS[table];
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new OperatorError(`Snapshot table "${table}" contains an invalid row.`);
      }
      const keys = Object.keys(row);
      if (keys.length !== cols.length || cols.some((col) => !Object.hasOwn(row, col))) {
        throw new OperatorError(`Snapshot table "${table}" has a malformed row schema.`);
      }
    }
  }
  if (!data.tables.members.length || !data.tables.spaces.some((s) => s.id === "commons")) {
    throw new OperatorError("Snapshot is missing bootstrapped Organization state.");
  }
  if (data.tables.handles.some((h) => h.kind === "draft")) {
    throw new OperatorError("Snapshot unexpectedly contains ephemeral draft handles.");
  }
  if (data.tables.physical_objects.some((p) => p.state === "uploading")) {
    throw new OperatorError("Snapshot unexpectedly contains uncommitted uploading objects.");
  }
  const physicalIds = new Set(data.tables.physical_objects.map((p) => String(p.id)));
  if (data.tables.handles.some((h) => !physicalIds.has(String(h.physical_id)))) {
    throw new OperatorError("Snapshot contains handles referencing missing physical objects.");
  }
  const computed = await checksum(
    snapshotDigestInput({
      version: data.version,
      schemaVersion: data.schemaVersion,
      installation: data.installation,
      date: data.date,
      at: data.at,
      auditSeqMax: data.auditSeqMax,
      counts: data.counts,
      tables: data.tables,
    }),
  );
  if (computed !== data.sha256) {
    throw new OperatorError("Snapshot checksum mismatch. Archive may be corrupted.");
  }
  return data as BackupPayload;
}

export async function sanitize(
  env: Env,
  time = Date.now(),
): Promise<{ clearedEphemeral: boolean; scrubbedTrash: number }> {
  if (env.MAINTENANCE !== "closed") {
    throw new OperatorError("Set HQ_MAINTENANCE=closed before running sanitize.");
  }
  await requirePaused(env);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM media_grants"),
    env.DB.prepare("DELETE FROM media_sessions"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM invitations"),
    env.DB.prepare("DELETE FROM challenges"),
    env.DB.prepare("DELETE FROM identity_proofs"),
    env.DB.prepare("DELETE FROM upload_transfers"),
    env.DB.prepare("DELETE FROM handles WHERE kind = 'draft'"),
    env.DB.prepare("UPDATE physical_objects SET expires_at = ? WHERE state = 'uploading'").bind(
      time,
    ),
  ]);
  let scrubbedTrash = 0;
  while (true) {
    const removed = await expireTrash(env, time, true);
    scrubbedTrash += removed;
    if (removed === 0) break;
  }
  return { clearedEphemeral: true, scrubbedTrash };
}

function orderDriveItems(rows: Record<string, unknown>[]) {
  const remaining = new Map(rows.map((r) => [String(r.id), r]));
  const ordered: Record<string, unknown>[] = [];
  const placed = new Set<string>();
  while (remaining.size) {
    let progressed = false;
    for (const [id, row] of remaining) {
      const parent = row.parent_id;
      if (parent === null || parent === undefined || placed.has(String(parent))) {
        ordered.push(row);
        placed.add(id);
        remaining.delete(id);
        progressed = true;
      }
    }
    if (!progressed) {
      throw new OperatorError("Snapshot drive_items contain an unresolvable parent cycle.");
    }
  }
  return ordered;
}

export async function restoreSnapshot(env: Env, source: string | Uint8Array, time = Date.now()) {
  if (env.MAINTENANCE !== "closed") {
    throw new OperatorError("Set HQ_MAINTENANCE=closed before restoring a snapshot.");
  }
  await requirePaused(env);
  let bytes: Uint8Array;
  if (typeof source === "string") {
    if (!/^backups\/\d{4}-\d{2}-\d{2}\.json\.gz$/.test(source)) {
      throw new OperatorError("Snapshot key must match backups/YYYY-MM-DD.json.gz.");
    }
    const obj = await env.VAULT.get(source);
    if (!obj) throw new OperatorError(`Snapshot "${source}" not found in R2.`);
    bytes = new Uint8Array(await obj.arrayBuffer());
  } else {
    bytes = source;
  }
  const snapshot = await verifySnapshot(bytes);
  const existing = await env.DB.batch([
    env.DB.prepare("SELECT count(*) AS n FROM members"),
    env.DB.prepare("SELECT count(*) AS n FROM spaces"),
  ]);
  const memberCount = (existing[0].results[0] as { n: number } | undefined)?.n ?? 0;
  const spaceCount = (existing[1].results[0] as { n: number } | undefined)?.n ?? 0;
  if (memberCount > 0 || spaceCount > 0) {
    throw new OperatorError("Target D1 database must be empty before restoring a snapshot.");
  }
  await env.DB.prepare(
    "UPDATE installation SET incident = 'restore-incomplete', epoch = epoch + 1 WHERE id = 1 AND closed = 1",
  ).run();
  const statements: D1PreparedStatement[] = [];
  let restoredRows = 0;
  for (const table of DURABLE_TABLES) {
    const cols = TABLE_COLUMNS[table];
    const rows =
      table === "drive_items" ? orderDriveItems(snapshot.tables[table]) : snapshot.tables[table];
    const placeholders = cols.map(() => "?").join(", ");
    const sql = `INSERT INTO ${table}(${cols.join(", ")}) VALUES (${placeholders})`;
    for (const row of rows) {
      const values = cols.map((c) => row[c]);
      statements.push(env.DB.prepare(sql).bind(...values));
      restoredRows++;
    }
  }
  if (snapshot.auditSeqMax > 0) {
    statements.push(
      env.DB.prepare("DELETE FROM sqlite_sequence WHERE name = 'audit_log'"),
      env.DB.prepare("INSERT INTO sqlite_sequence(name, seq) VALUES ('audit_log', ?)").bind(
        snapshot.auditSeqMax,
      ),
    );
  }
  statements.push(
    env.DB.prepare("UPDATE installation SET installation = ? WHERE id = 1").bind(
      snapshot.installation,
    ),
  );
  const chunkSize = 100;
  for (let i = 0; i < statements.length; i += chunkSize) {
    await env.DB.batch(statements.slice(i, i + chunkSize));
  }
  const fk = await env.DB.prepare("PRAGMA foreign_key_check").all();
  if (fk.results.length > 0) {
    throw new OperatorError(
      `Restore failed foreign-key verification with ${fk.results.length} violations.`,
    );
  }
  const sanitized = await sanitize(env, time);
  await env.DB.prepare(
    "UPDATE installation SET incident = 'restore' WHERE id = 1 AND closed = 1 AND incident = 'restore-incomplete'",
  ).run();
  return {
    installation: snapshot.installation,
    date: snapshot.date,
    at: snapshot.at,
    restoredRows,
    ...sanitized,
  };
}
