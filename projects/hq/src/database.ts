import type { Env } from "../cloudflare.config.ts";
import { type Effect, erasesContent, prepare, resolveIntent } from "./ledger.ts";
import type { Records } from "./records.ts";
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

type Kind = keyof Records;
type Value = string | number | null;
type DB = Env["DB"];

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

  async list<K extends Kind>(kind: K, where = "1", ...params: Value[]): Promise<Records[K][]> {
    const { results } = await this.sql(
      `SELECT data FROM current WHERE kind=? AND ${where}`,
      kind,
      ...params,
    ).all<{ data: string }>();
    return results.map((row) => JSON.parse(row.data));
  }

  async get<K extends Kind>(kind: K, id: string): Promise<Records[K] | undefined> {
    return (await this.list(kind, "id=?", id))[0];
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
  const state = await db
    .prepare("SELECT epoch,closed,(SELECT max(seq) FROM revisions) AS seq FROM gate WHERE id=1")
    .first<{ epoch: number; closed: number; seq: number }>();
  requireThat(state && !!state.closed === offline, "服务暂停，请稍后再试。", 503);
  return state;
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
      AND (r.id IN (SELECT value FROM json_each(?)) OR json_extract(r.data,'$.target') IN (SELECT value FROM json_each(?))
        OR json_extract(r.data,'$.space')=?)))`,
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
