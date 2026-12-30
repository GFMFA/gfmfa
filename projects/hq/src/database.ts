import type { Env } from "../cloudflare.config.ts";
import { type Effect, erasesContent, prepare, resolveIntent } from "./ledger.ts";
import type { Member, Records } from "./records.ts";
import { opaque } from "./secrets.ts";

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

export type Kind = keyof Records;
export type Value = string | number | null;
type DB = Env["DB"];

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

export interface GateRow {
  epoch: number;
  closed: number;
  seq: number;
}

export const GATE_SQL =
  "SELECT epoch,closed,(SELECT max(seq) FROM revisions) AS seq FROM gate WHERE id=1";

export const ACTOR_SQL =
  "SELECT m.data FROM current s JOIN current m ON m.kind='member' AND m.id=s.member_ref WHERE s.kind='session' AND s.id=? AND s.expires>? AND m.active=1";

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

export function parseRow<T>(result: D1Result): T | undefined {
  const raw = (result.results[0] as { data?: string } | undefined)?.data;
  return raw ? (JSON.parse(raw) as T) : undefined;
}

export function parseRows<T>(result: D1Result): T[] {
  return (result.results as { data: string }[]).map((row) => JSON.parse(row.data) as T);
}

export function checkGate(row: GateRow | undefined, offline = false): GateRow {
  requireThat(row && !!row.closed === offline, "服务暂停，请稍后再试。", 503);
  return row;
}

export function requireActor(result: D1Result): Member {
  const member = parseRow<Member>(result);
  requireThat(member?.active, "请重新登录。", 401);
  return member;
}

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
    this.offline = offline;
  }

  sql(text: string, ...args: Value[]) {
    return this.db.prepare(text).bind(...args);
  }

  actor(token: string) {
    return this.sql(ACTOR_SQL, token, this.now);
  }

  getStmt(kind: Kind, id: string) {
    return this.sql("SELECT data FROM current WHERE kind=? AND id=?", kind, id);
  }

  listStmt(kind: Kind, where = "1", ...params: Value[]) {
    return this.sql(`SELECT data FROM current WHERE kind=? AND ${where}`, kind, ...params);
  }

  inStmt(kind: Kind, ids: Iterable<string>, extra = "", ...params: Value[]) {
    const where = extra ? `${extra} AND ` : "";
    return this.sql(
      `SELECT data FROM current WHERE kind=? AND ${where}id IN (SELECT value FROM json_each(?))`,
      kind,
      ...params,
      JSON.stringify([...new Set(ids)]),
    );
  }

  itemsIn(ids: Iterable<string>, spaces: string[]) {
    return this.inStmt(
      "item",
      ids,
      "removed IS NULL AND space IN (SELECT value FROM json_each(?))",
      JSON.stringify(spaces),
    );
  }

  // First wave prepends gate snapshot; subsequent final wave can pass verify=true
  // to append the consistency check into the same D1 batch (saving a full RTT).
  async batch(stmts: D1PreparedStatement[], options: { verify?: boolean } = {}) {
    const first = this.waves === 0;
    const verify = !first && !!options.verify;
    const all: D1PreparedStatement[] = [];
    if (first) all.push(this.db.prepare(GATE_SQL));
    all.push(...stmts);
    if (verify) all.push(this.db.prepare(GATE_SQL));
    const res = await this.db.batch(all);
    this.waves++;
    let start = 0;
    let end = res.length;
    if (first) {
      const state = checkGate(res[0].results[0] as GateRow | undefined, this.offline);
      this.epoch = state.epoch;
      this.revision = state.seq;
      start = 1;
    }
    if (verify) {
      const endState = checkGate(
        res[res.length - 1].results[0] as GateRow | undefined,
        this.offline,
      );
      end = res.length - 1;
      if (endState.epoch !== this.epoch || endState.seq !== this.revision) {
        throw new StaleRead();
      }
      this.verified = true;
    } else if (!first) {
      this.verified = false;
    }
    return res.slice(start, end);
  }
}

class StaleRead extends Error {}

// Multi-wave atomic read seam: 1 wave = 1 D1 RTT with zero post-check;
// 2 waves = 2 D1 RTTs when the second wave passes { verify: true }.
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
        const end = checkGate(
          (await env.DB.prepare(GATE_SQL).first<GateRow>()) ?? undefined,
          offline,
        );
        if (end.epoch !== session.epoch || end.seq !== session.revision) continue;
      }
      return result;
    } catch (error) {
      if (error instanceof StaleRead) continue;
      throw error;
    }
  }
  throw new Refusal("多人正在修改，请重试。", 409);
}

export class Change {
  db: DB;
  revision: number;
  now: number;
  writes: D1PreparedStatement[] = [];
  effects: Effect[] = [];
  constructor(db: DB, revision: number, now: number) {
    this.db = db;
    this.revision = revision;
    this.now = now;
  }

  sql(text: string, ...args: Value[]) {
    return this.db.prepare(text).bind(...args);
  }

  async batch(stmts: D1PreparedStatement[]) {
    return this.db.batch(stmts);
  }

  itemsIn(ids: Iterable<string>, spaces: string[]) {
    return this.sql(
      `SELECT data FROM current WHERE kind='item' AND removed IS NULL
       AND id IN (SELECT value FROM json_each(?)) AND space IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...new Set(ids)]),
      JSON.stringify(spaces),
    );
  }

  async list<K extends Kind>(kind: K, where = "1", ...params: Value[]): Promise<Records[K][]> {
    const { results } = await this.sql(
      `SELECT data FROM current WHERE kind=? AND ${where}`,
      kind,
      ...params,
    ).all<{ data: string }>();
    return results.map((row) => JSON.parse(row.data));
  }

  async get<K extends Kind>(kind: K, id: string): Promise<Records[K] | undefined> {
    const row = await this.sql("SELECT data FROM current WHERE kind=? AND id=?", kind, id).first<{
      data: string;
    }>();
    return row ? JSON.parse(row.data) : undefined;
  }

  async getMany<K extends Kind>(kind: K, ids: string[]): Promise<Records[K][]> {
    if (!ids.length) return [];
    const unique = [...new Set(ids)];
    return this.list(kind, "id IN (SELECT value FROM json_each(?))", JSON.stringify(unique));
  }

  put<K extends Kind>(kind: K, row: Records[K]) {
    const next = this.revision + 1;
    this.writes.push(
      this.sql(
        "UPDATE records SET until=? WHERE kind=? AND id=? AND until IS NULL",
        next,
        kind,
        row.id,
      ),
      this.sql(
        "INSERT INTO records(kind,id,since,data) VALUES(?,?,?,?)",
        kind,
        row.id,
        next,
        JSON.stringify(row),
      ),
    );
  }

  audit(actor: string, action: string, target: string, space?: string) {
    this.put("audit", {
      id: opaque(),
      actor,
      action,
      target,
      space,
      revision: this.revision + 1,
      at: this.now,
    });
  }

  remove(kind: Kind, id: string) {
    this.writes.push(
      this.sql(
        "UPDATE records SET until=? WHERE kind=? AND id=? AND until IS NULL",
        this.revision + 1,
        kind,
        id,
      ),
    );
  }

  forget(kind: Kind, id: string) {
    this.writes.push(this.sql("DELETE FROM records WHERE kind=? AND id=?", kind, id));
  }
}

async function latest(db: DB, offline: boolean) {
  const state = await db.prepare(GATE_SQL).first<GateRow>();
  return checkGate(state ?? undefined, offline);
}

// A concurrent writer can invalidate a finished or in-flight export before
// deleting its historical payload. Match the original cut, including notices.
function invalidate(tx: Change) {
  for (const effect of tx.effects) {
    if (!erasesContent(effect)) continue;
    const targets = JSON.stringify(
      effect.kind === "dispose" ? [effect.subject] : [effect.subject, ...effect.targets],
    );
    // The restored history cannot disprove a match in the previous database.
    tx.writes.unshift(
      tx.sql(
        `UPDATE snapshots SET state='retired' WHERE state='prior' OR (state!='retired'
    AND EXISTS (SELECT 1 FROM records r WHERE r.since<=snapshots.cutoff AND (r.until IS NULL OR r.until>snapshots.cutoff)
      AND (r.id IN (SELECT value FROM json_each(?)) OR r.target_ref IN (SELECT value FROM json_each(?))
        OR r.space=?)))`,
        targets,
        targets,
        effect.kind === "dispose" ? effect.subject : null,
      ),
    );
  }
}

async function protect(env: Env, tx: Change) {
  invalidate(tx);
  const intent = tx.effects.length
    ? await prepare(env, tx.revision, tx.effects).catch(() => {
        console.error(
          "Cannot confirm the authorization ledger intent. Check R2 and ledger continuity.",
        );
        throw new Refusal("暂时无法安全记录变更，请稍后重试。", 503);
      })
    : null;
  const operation = intent?.operation ?? null;
  if (intent)
    tx.writes.push(tx.sql("UPDATE gate SET witness=? WHERE id=1", JSON.stringify(intent.witness)));
  return operation;
}

// All writers append exactly one revision. A conflicting primary key rolls back
// the entire D1 batch, including writes planned under stale authority.
export async function transact<T>(
  env: Env,
  plan: (tx: Change) => Promise<T>,
  offline = false,
): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { epoch, seq } = await latest(env.DB, offline);
    const tx = new Change(env.DB, seq, Date.now());
    const result = await plan(tx);
    if (!tx.writes.length) {
      const end = await latest(env.DB, offline);
      if (end.epoch === epoch && end.seq === tx.revision) return result;
      continue;
    }
    const operation = await protect(env, tx);
    const next = tx.revision + 1;
    try {
      await env.DB.batch([
        tx.sql(
          "INSERT INTO revisions(seq,at,operation) VALUES(CASE WHEN (SELECT epoch FROM gate WHERE id=1)=? THEN ? ELSE 0 END,?,?)",
          epoch,
          next,
          tx.now,
          operation,
        ),
        ...tx.writes,
      ]);
    } catch (error) {
      if (operation) {
        const proof = await tx
          .sql("SELECT seq FROM revisions WHERE operation=?", operation)
          .first<number>("seq");
        if (proof === next) {
          await resolveIntent(env, operation, proof);
          return result;
        }
      }
      if (
        !(
          error instanceof Error &&
          error.message.includes("UNIQUE constraint failed: revisions.seq")
        )
      )
        throw error;
      if (operation) await resolveIntent(env, operation, null);
      continue;
    }
    if (operation) await resolveIntent(env, operation, next);
    return result;
  }
  throw new Refusal("多人正在修改，请重试。", 409);
}
