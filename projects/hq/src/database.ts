import type { Env } from "../cloudflare.config.ts";
import type { DriveItem, Member } from "./records.ts";
import { opaque } from "./secrets.ts";

export const SCHEMA_VERSION = 2;

export class Refusal extends Error {
  status: number;
  suggestedName?: string;
  constructor(message: string, status = 400, suggestedName?: string) {
    super(message);
    this.status = status;
    this.suggestedName = suggestedName;
  }
}

export function requireThat(
  condition: unknown,
  message = "此内容不可用",
  status = 404,
): asserts condition {
  if (!condition) throw new Refusal(message, status);
}

export type Value = string | number | null;
type DB = Env["DB"];

// Keep logical watermarks strictly monotonic across same-millisecond writes.
// committedMark advances only after a D1 batch commits, so concurrent reads that
// executed before a revocation can never be stamped with the post-revocation mark.
let nextMark = 0;
let committedMark = 0;

export function tickMark(_db?: DB): number {
  const scaled = Date.now() * 1024;
  nextMark = scaled < nextMark - 60_000 * 1024 ? scaled : Math.max(scaled, nextMark + 1);
  return nextMark;
}

export function commitMark(mark: number): void {
  if (mark < committedMark - 60_000 * 1024 || mark > committedMark) {
    committedMark = mark;
  }
}

export function peekMark(_db?: DB): number {
  const scaled = Date.now() * 1024;
  if (committedMark === 0 || scaled < committedMark - 60_000 * 1024) {
    committedMark = scaled;
  }
  return committedMark;
}

const READ_REV = Symbol("readRev");

export function tagRevision<T extends object>(value: T, revision: number): T {
  Object.defineProperty(value, READ_REV, { value: revision, enumerable: false });
  return value;
}

export function getRevision(value: unknown): number {
  if (!value || typeof value !== "object") return 0;
  const sym = (value as Record<symbol, unknown>)[READ_REV];
  if (typeof sym === "number") return sym;
  if ("through" in value && typeof value.through === "number") return value.through;
  return 0;
}

export interface InstallationRow {
  schema_version: number;
  installation: string;
  closed: number;
  epoch: number;
  incident: string | null;
}

export const INSTALLATION_SQL =
  "SELECT schema_version, installation, closed, epoch, incident FROM installation WHERE id = 1";

export const ACTOR_SQL = `SELECT
  m.id, m.email, m.real_name, m.display_name, m.bio, m.contacts,
  m.avatar_handle_id, m.org_admin, m.active, m.activation_at,
  m.profile_version, m.auth_version, m.name_keys
FROM sessions s
JOIN members m ON m.id = s.member_id
WHERE s.id = ? AND s.expires_at > ? AND m.active = 1`;

export interface MemberRow {
  id: string;
  email: string;
  real_name: string;
  display_name: string;
  bio: string;
  contacts: string;
  avatar_handle_id: string | null;
  org_admin: number;
  active: number;
  activation_at: number;
  profile_version: number;
  auth_version: number;
  name_keys: string;
}

export function toMember(row: MemberRow): Member {
  return {
    id: row.id,
    email: row.email,
    realName: row.real_name,
    displayName: row.display_name,
    bio: row.bio,
    contacts: row.contacts,
    avatar: row.avatar_handle_id ?? undefined,
    orgAdmin: Boolean(row.org_admin),
    active: Boolean(row.active),
    activation: row.activation_at,
    profileVersion: row.profile_version,
    authVersion: row.auth_version,
    keys: JSON.parse(row.name_keys) as string[],
  };
}

export interface DriveItemRow {
  id: string;
  space_id: string;
  parent_id: string | null;
  kind: "folder" | "file";
  name: string;
  handle_id: string | null;
  bytes: number | null;
  mime: string | null;
  creator_id: string;
  created_at: number;
  removed_root_id: string | null;
  version: number;
}

export function toDriveItem(row: DriveItemRow): DriveItem {
  return {
    id: row.id,
    space: row.space_id,
    parent: row.parent_id ?? undefined,
    kind: row.kind,
    name: row.name,
    handle: row.handle_id ?? undefined,
    bytes: row.bytes ?? undefined,
    mime: row.mime ?? undefined,
    creator: row.creator_id,
    created: row.created_at,
    removed: row.removed_root_id ?? undefined,
    version: row.version,
  };
}

export function checkGate(row: InstallationRow | undefined, offline = false): InstallationRow {
  requireThat(
    row && row.schema_version === SCHEMA_VERSION && Boolean(row.closed) === offline,
    "服务暂停，请稍后再试。",
    503,
  );
  return row;
}

export async function readInstallation(db: DB, offline = false): Promise<InstallationRow> {
  let row: InstallationRow | null;
  try {
    row = await db.prepare(INSTALLATION_SQL).first<InstallationRow>();
  } catch {
    throw new Refusal("服务暂停，请稍后再试。", 503);
  }
  return checkGate(row ?? undefined, offline);
}

export function requireActor(result: D1Result): Member {
  const row = result.results[0] as MemberRow | undefined;
  requireThat(row && row.active === 1, "请重新登录。", 401);
  return toMember(row);
}

export interface BatchReader {
  sql(text: string, ...args: Value[]): D1PreparedStatement;
  itemsIn(ids: Iterable<string>, spaces: string[]): D1PreparedStatement;
  batch(stmts: D1PreparedStatement[], options?: { verify?: boolean }): Promise<D1Result[]>;
}

export async function batchMap<K extends string>(
  r: BatchReader,
  queries: Partial<Record<K, D1PreparedStatement>>,
  verify = false,
): Promise<Partial<Record<K, D1Result>>> {
  const entries = Object.entries(queries).filter(
    (entry): entry is [K, D1PreparedStatement] => !!entry[1],
  );
  if (!entries.length) return {};
  const results = await r.batch(
    entries.map(([, stmt]) => stmt),
    { verify },
  );
  return Object.fromEntries(entries.map(([key], i) => [key, results[i]])) as Partial<
    Record<K, D1Result>
  >;
}

const GUARD_PREFIX =
  "INSERT INTO installation(id, schema_version, closed, epoch) SELECT 2, 0, 0, 1 WHERE ";

export function guardSql(db: DB, existsSql: string, ...args: Value[]) {
  return db.prepare(`${GUARD_PREFIX}NOT EXISTS (${existsSql})`).bind(...args);
}

export function guardNotSql(db: DB, existsSql: string, ...args: Value[]) {
  return db.prepare(`${GUARD_PREFIX}EXISTS (${existsSql})`).bind(...args);
}

class StaleRead extends Error {}

export class ReadSession implements BatchReader {
  db: DB;
  now: number;
  epoch = 0;
  revision = 0;
  waves = 0;
  verified = false;
  offline: boolean;

  constructor(db: DB, now: number, offline: boolean) {
    this.db = db;
    this.now = now;
    this.revision = peekMark(db);
    this.offline = offline;
  }

  sql(text: string, ...args: Value[]) {
    return this.db.prepare(text).bind(...args);
  }

  actor(token: string) {
    return this.sql(ACTOR_SQL, token, this.now);
  }

  itemsIn(ids: Iterable<string>, spaces: string[]) {
    return this.sql(
      `SELECT id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version
       FROM drive_items
       WHERE removed_root_id IS NULL
         AND id IN (SELECT value FROM json_each(?))
         AND space_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...new Set(ids)]),
      JSON.stringify(spaces),
    );
  }

  async batch(stmts: D1PreparedStatement[], options: { verify?: boolean } = {}) {
    const first = this.waves === 0;
    const verify = !first && !!options.verify;
    const all: D1PreparedStatement[] = [];
    if (first) all.push(this.db.prepare(INSTALLATION_SQL));
    all.push(...stmts);
    if (verify) all.push(this.db.prepare(INSTALLATION_SQL));
    const markBefore = peekMark(this.db);
    let res: D1Result[];
    try {
      res = await this.db.batch(all);
    } catch (error) {
      if (isSchemaError(error)) throw new Refusal("服务暂停，请稍后再试。", 503);
      throw error;
    }
    const markAfter = peekMark(this.db);
    if (markAfter !== markBefore || (this.waves > 0 && markAfter !== this.revision)) {
      throw new StaleRead();
    }
    this.revision = markAfter;
    this.waves++;
    let start = 0;
    let end = res.length;
    if (first) {
      const state = checkGate(res[0].results[0] as InstallationRow | undefined, this.offline);
      this.epoch = state.epoch;
      start = 1;
    }
    if (verify) {
      const endState = checkGate(
        res[res.length - 1].results[0] as InstallationRow | undefined,
        this.offline,
      );
      end = res.length - 1;
      if (endState.epoch !== this.epoch) throw new StaleRead();
      this.verified = true;
    } else if (!first) {
      this.verified = false;
    }
    return res.slice(start, end);
  }
}

export async function readConsistent<T>(
  env: Env,
  run: (r: ReadSession) => Promise<T>,
  offline = false,
): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const session = new ReadSession(env.DB, Date.now(), offline);
    try {
      const result = await run(session);
      if (session.waves > 1 && !session.verified) {
        const end = await readInstallation(env.DB, offline);
        if (end.epoch !== session.epoch) continue;
      }
      return result;
    } catch (error) {
      if (error instanceof StaleRead) continue;
      throw error;
    }
  }
  throw new Refusal("多人正在修改，请重试。", 409);
}

export class Change implements BatchReader {
  db: DB;
  now: number;
  mark: number;
  preGuards: D1PreparedStatement[] = [];
  writes: D1PreparedStatement[] = [];
  postGuards: D1PreparedStatement[] = [];

  constructor(db: DB, now: number, mark: number) {
    this.db = db;
    this.now = now;
    this.mark = mark;
  }

  sql(text: string, ...args: Value[]) {
    return this.db.prepare(text).bind(...args);
  }

  async batch(stmts: D1PreparedStatement[]) {
    return this.db.batch(stmts);
  }

  itemsIn(ids: Iterable<string>, spaces: string[]) {
    return this.sql(
      `SELECT id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version
       FROM drive_items
       WHERE removed_root_id IS NULL
         AND id IN (SELECT value FROM json_each(?))
         AND space_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...new Set(ids)]),
      JSON.stringify(spaces),
    );
  }

  guard(existsSql: string, ...args: Value[]) {
    this.preGuards.push(guardSql(this.db, existsSql, ...args));
  }

  guardNot(existsSql: string, ...args: Value[]) {
    this.preGuards.push(guardNotSql(this.db, existsSql, ...args));
  }

  postGuard(existsSql: string, ...args: Value[]) {
    this.postGuards.push(guardSql(this.db, existsSql, ...args));
  }

  audit(actor: string, action: string, target: string, space?: string) {
    this.writes.push(
      this.sql(
        "INSERT INTO audit_log(id, actor_id, action, target_id, space_id, at) VALUES (?, ?, ?, ?, ?, ?)",
        opaque(),
        actor,
        action,
        target,
        space ?? null,
        this.now,
      ),
    );
  }
}

export function isSchemaError(error: unknown) {
  return error instanceof Error && /no such table|no such column|SQLITE_ERROR/i.test(error.message);
}

function isRetryableConflict(error: unknown) {
  if (!(error instanceof Error)) return false;
  return (
    error.message.includes("CHECK constraint failed: id = 1") ||
    error.message.includes("UNIQUE constraint failed")
  );
}

export async function transact<T>(
  env: Env,
  plan: (tx: Change) => Promise<T>,
  offline = false,
): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const state = await readInstallation(env.DB, offline);
    const tx = new Change(env.DB, Date.now(), tickMark(env.DB));
    const result = await plan(tx);
    if (!tx.writes.length) {
      const end = await readInstallation(env.DB, offline);
      if (end.epoch === state.epoch) return result;
      continue;
    }
    const gateGuard = guardSql(
      env.DB,
      "SELECT 1 FROM installation WHERE id = 1 AND schema_version = ? AND closed = ? AND epoch = ?",
      SCHEMA_VERSION,
      Number(offline),
      state.epoch,
    );
    try {
      await env.DB.batch([gateGuard, ...tx.preGuards, ...tx.writes, ...tx.postGuards]);
      commitMark(tx.mark);
      return result;
    } catch (error) {
      if (isSchemaError(error)) throw new Refusal("服务暂停，请稍后再试。", 503);
      if (!isRetryableConflict(error)) throw error;
    }
  }
  throw new Refusal("多人正在修改，请重试。", 409);
}
