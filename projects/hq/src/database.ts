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

const READ_REV = Symbol("readRev");
const READ_TOKEN = Symbol("readToken");

export function tagRead<T extends object>(value: T, revision: number, token = ""): T {
  Object.defineProperty(value, READ_REV, { value: revision, enumerable: false });
  if (token) Object.defineProperty(value, READ_TOKEN, { value: token, enumerable: false });
  return value;
}

export function getRevision(value: unknown): number {
  if (!value || typeof value !== "object") return 0;
  const sym = (value as Record<symbol, unknown>)[READ_REV];
  if (typeof sym === "number") return sym;
  if ("through" in value && typeof value.through === "number") return value.through;
  return 0;
}

export function getReadToken(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const sym = (value as Record<symbol, unknown>)[READ_TOKEN];
  return typeof sym === "string" ? sym : "";
}

export function readTokensCompatible(resultToken: string, scopeToken: string): boolean {
  if (!resultToken || !scopeToken) return false;
  const [rEpoch, rAuth, rSpaces = ""] = resultToken.split("|");
  const [sEpoch, sAuth, sSpaces = ""] = scopeToken.split("|");
  if (rEpoch !== sEpoch || rAuth !== sAuth) return false;
  if (!rSpaces) return true;
  const scopeSet = new Set(sSpaces ? sSpaces.split(",") : []);
  for (const entry of rSpaces.split(",")) {
    if (!scopeSet.has(entry)) return false;
  }
  return true;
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

export const MEMBER_COLS = `id, email, real_name, display_name, bio, contacts, avatar_handle_id,
  org_admin, active, activation_at, profile_version, auth_version, updated_at, read_updated_at, name_keys`;

export const ACTOR_SQL = `SELECT
  m.id, m.email, m.real_name, m.display_name, m.bio, m.contacts,
  m.avatar_handle_id, m.org_admin, m.active, m.activation_at,
  m.profile_version, m.auth_version, m.updated_at, m.read_updated_at, m.name_keys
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
  updated_at: number;
  read_updated_at: number;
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
    updatedAt: row.updated_at,
    readUpdatedAt: row.read_updated_at,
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

export function isSchemaError(error: unknown) {
  return error instanceof Error && /no such table|no such column|SQLITE_ERROR/i.test(error.message);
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
  } catch (error) {
    if (!isSchemaError(error)) {
      console.error(JSON.stringify({ event: "d1-gate-read-failed" }));
    }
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

class StaleRead extends Error {}

export class ReadSession implements BatchReader {
  db: DB;
  now: number;
  epoch = 0;
  revision = 0;
  token = "";
  waves = 0;
  verified = false;
  offline: boolean;
  private verifyAuth?: { memberId: string; authVersion: number };
  private verifySpaces: {
    spaceId: string;
    stateVersion: number;
    contentVersion: number;
    driveVersion: number;
  }[] = [];

  constructor(db: DB, now: number, offline: boolean) {
    this.db = db;
    this.now = now;
    this.offline = offline;
  }

  sql(text: string, ...args: Value[]) {
    return this.db.prepare(text).bind(...args);
  }

  actor(token: string) {
    return this.sql(ACTOR_SQL, token, this.now);
  }

  observe(
    member: Member,
    spaces: {
      id: string;
      stateVersion?: number;
      contentVersion?: number;
      driveVersion?: number;
      updatedAt?: number;
    }[],
    focusSpace?: {
      id: string;
      stateVersion?: number;
      contentVersion?: number;
      driveVersion?: number;
      updatedAt?: number;
    },
    extraWatermark = 0,
  ) {
    let maxMark = Math.max(member.updatedAt ?? 0, member.readUpdatedAt ?? 0, extraWatermark);
    for (const s of spaces) {
      if ((s.updatedAt ?? 0) > maxMark) maxMark = s.updatedAt ?? 0;
    }
    if (focusSpace && (focusSpace.updatedAt ?? 0) > maxMark) maxMark = focusSpace.updatedAt ?? 0;
    this.revision = maxMark || this.now * 1024;
    const spaceSig = spaces
      .map((s) => `${s.id}:${s.stateVersion ?? 1}:${s.contentVersion ?? 1}:${s.driveVersion ?? 1}`)
      .sort()
      .join(",");
    this.token = `${this.epoch}|${member.id}:${member.authVersion ?? 1}|${spaceSig}`;
    this.verifyAuth = { memberId: member.id, authVersion: member.authVersion ?? 1 };
    const checked = new Map<
      string,
      { spaceId: string; stateVersion: number; contentVersion: number; driveVersion: number }
    >();
    for (const s of focusSpace ? [...spaces, focusSpace] : spaces) {
      checked.set(s.id, {
        spaceId: s.id,
        stateVersion: s.stateVersion ?? 1,
        contentVersion: s.contentVersion ?? 1,
        driveVersion: s.driveVersion ?? 1,
      });
    }
    this.verifySpaces = [...checked.values()];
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

  private verificationStmts() {
    const out: D1PreparedStatement[] = [this.db.prepare(INSTALLATION_SQL)];
    if (this.verifyAuth) {
      out.push(
        this.sql(
          "SELECT 1 FROM members WHERE id = ? AND active = 1 AND auth_version = ?",
          this.verifyAuth.memberId,
          this.verifyAuth.authVersion,
        ),
      );
    }
    if (this.verifySpaces.length) {
      const expected = this.verifySpaces.map((s) => ({
        id: s.spaceId,
        sv: s.stateVersion,
        cv: s.contentVersion,
        dv: s.driveVersion,
      }));
      out.push(
        this.sql(
          `SELECT 1 WHERE (
             SELECT count(*) FROM json_each(?)
             JOIN spaces s ON s.id = json_extract(json_each.value, '$.id')
               AND s.state_version = json_extract(json_each.value, '$.sv')
               AND s.content_version = json_extract(json_each.value, '$.cv')
               AND s.drive_version = json_extract(json_each.value, '$.dv')
           ) = ?`,
          JSON.stringify(expected),
          expected.length,
        ),
      );
    }
    return out;
  }

  private checkVerification(tail: D1Result[]) {
    const endState = checkGate(tail[0].results[0] as InstallationRow | undefined, this.offline);
    if (endState.epoch !== this.epoch) throw new StaleRead();
    for (let i = 1; i < tail.length; i++) {
      if (!tail[i].results.length) throw new StaleRead();
    }
  }

  async batch(stmts: D1PreparedStatement[], options: { verify?: boolean } = {}) {
    const first = this.waves === 0;
    const verify = !first && !!options.verify;
    const all: D1PreparedStatement[] = [];
    if (first) all.push(this.db.prepare(INSTALLATION_SQL));
    all.push(...stmts);
    const tailStmts = verify ? this.verificationStmts() : [];
    all.push(...tailStmts);
    let res: D1Result[];
    try {
      res = await this.db.batch(all);
    } catch (error) {
      if (isSchemaError(error)) throw new Refusal("服务暂停，请稍后再试。", 503);
      throw error;
    }
    this.waves++;
    let start = 0;
    let end = res.length;
    if (first) {
      const state = checkGate(res[0].results[0] as InstallationRow | undefined, this.offline);
      this.epoch = state.epoch;
      start = 1;
    }
    if (verify) {
      end = res.length - tailStmts.length;
      this.checkVerification(res.slice(end));
      this.verified = true;
    } else if (!first) {
      this.verified = false;
    }
    return res.slice(start, end);
  }

  async finishVerification() {
    if (this.waves <= 1 || this.verified) return;
    const tailStmts = this.verificationStmts();
    const tail = await this.db.batch(tailStmts);
    this.checkVerification(tail);
    this.verified = true;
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
      await session.finishVerification();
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

  constructor(db: DB, now: number) {
    this.db = db;
    this.now = now;
    this.mark = now * 1024;
  }

  // Advance logical watermark strictly past any observed D1 row watermark so sequential
  // commits stay strictly ordered across Worker isolates and within the same millisecond.
  advance(...floors: (number | undefined | null)[]) {
    let highest = this.mark;
    for (const floor of floors) {
      if (typeof floor === "number" && floor >= highest) highest = floor + 1;
    }
    this.mark = highest;
    return this.mark;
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
    const tx = new Change(env.DB, Date.now());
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
      return result;
    } catch (error) {
      if (isSchemaError(error)) throw new Refusal("服务暂停，请稍后再试。", 503);
      if (!isRetryableConflict(error)) throw error;
    }
  }
  throw new Refusal("多人正在修改，请重试。", 409);
}
