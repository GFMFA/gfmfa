import type { Env } from "../cloudflare.config.ts";
import { opaque } from "./secrets.ts";

// Only messages prepared for the operator may appear on durable receipts.
export class OperatorError extends Error {}

export type Effect =
  | { kind: "erase-items"; subject: string; space: string; targets: string[] }
  | {
      kind: "erase";
      subject: string;
      space: string;
      targets: string[];
      post: string;
      whole: boolean;
    }
  | { kind: "private"; subject: string; members: string[]; managers: string[] }
  | { kind: "orphan"; subject: string; at: number }
  | { kind: "dispose"; subject: string }
  | { kind: "manager"; subject: string; space: string; appoint: boolean }
  | { kind: "remove"; subject: string; space: string }
  | { kind: "rebind"; subject: string; reset?: boolean }
  | { kind: "deactivate"; subject: string }
  | { kind: "orgAdmin"; subject: string; orgAdmin: boolean };

export function erasesContent(effect: Effect) {
  return effect.kind === "erase" || effect.kind === "dispose" || effect.kind === "erase-items";
}

type Event = { operation: string } & (
  | { type: "intent"; generation: number; effects: Effect[] }
  | { type: "committed"; revision: number }
  | { type: "rejected" }
);
export interface Head {
  position: number;
  hash: string;
}
const key = "ledger/head";

export async function checksum(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}

async function readLink(bucket: R2Bucket, tip: Head): Promise<Line> {
  const object = await bucket.get(`ledger/log/${tip.hash}`);
  const raw = await object?.text();
  if (!raw || (await checksum(raw)) !== tip.hash)
    throw new OperatorError("Missing or damaged ledger link. Recover the original log.");
  const line: Line = JSON.parse(raw);
  if (
    !["committed", "rejected", "intent"].includes(line.type) ||
    line.version !== 1 ||
    !Number.isSafeInteger(line.position) ||
    line.position < 1 ||
    line.position !== tip.position ||
    (line.position === 1) !== (line.previous === null)
  )
    throw new OperatorError("Invalid ledger position. Keep HQ paused.");
  return line;
}

async function contains(bucket: R2Bucket, target: Head, from?: Head | null) {
  let current = from === undefined ? await (await bucket.get(key))?.json<Head>() : from;
  while (current && current.position >= target.position) {
    const line = await readLink(bucket, current);
    if (current.hash === target.hash) return true;
    current = line.previous ? { hash: line.previous, position: line.position - 1 } : undefined;
  }
  return false;
}

async function confirm(bucket: R2Bucket, target: Head, from?: Head | null) {
  if (!(await contains(bucket, target, from)))
    throw new OperatorError("Unconfirmed ledger append. Verify head continuity.");
}

async function append(env: Env, event: Event) {
  const { VAULT } = env;
  const anchor = await watermark(env);
  const absent = new Headers({ "If-None-Match": "*" });
  for (let i = 0; i < 6; i++) {
    const head = await VAULT.get(key);
    const previous = head ? await head.json<Head>() : null;
    if (anchor) await confirm(VAULT, anchor, previous);
    else if (previous) await readLink(VAULT, previous);
    const position = (previous?.position ?? 0) + 1;
    const body = JSON.stringify({
      ...event,
      version: 1,
      position,
      previous: previous?.hash ?? null,
    });
    const hash = await checksum(body);
    const created = await VAULT.put(`ledger/log/${hash}`, body, { onlyIf: absent });
    if (!created) await readLink(VAULT, { position, hash });
    const next = await VAULT.put(key, JSON.stringify({ hash, position }), {
      onlyIf: head ? { etagMatches: head.etag } : absent,
    }).catch(async (error) => {
      if (i >= 2) throw error;
      // R2 rate limits repeated writes to the same key. An interrupted put
      // may already have advanced the head.
      const current = await VAULT.get(key);
      if (current && (await contains(VAULT, { hash, position }, await current.json<Head>())))
        return current;
      await new Promise((resolve) => setTimeout(resolve, 1100 * (i + 1)));
      return null;
    });
    if (next) {
      await confirm(VAULT, { hash, position });
      return { hash, position };
    }
  }
  throw new OperatorError("Ledger head contested");
}

export async function prepare(env: Env, generation: number, effects: Effect[]) {
  const operation = opaque();
  const witness = await append(env, { operation, type: "intent", generation, effects });
  return { operation, witness };
}

export async function resolveIntent(env: Env, operation: string, revision: number | null) {
  try {
    await append(
      env,
      revision === null
        ? { type: "rejected", operation }
        : { type: "committed", operation, revision },
    );
  } catch {
    // D1 already decided. Retrying the business action could apply it twice.
    console.warn(JSON.stringify({ event: "ledger-reconciliation-needed", operation }));
  }
}

type Line = Event & { position: number; version: 1; previous: string | null };
type Intent = Extract<Line, { type: "intent" }>;
type Result = Exclude<Line, Intent>;

async function watermark({ DB }: Env): Promise<Head | null> {
  const value = await DB.prepare("SELECT witness FROM gate WHERE id=1").first<string>("witness");
  return value ? JSON.parse(value) : null;
}

export async function inspectLedger(env: Env) {
  return scan(env, null);
}

function recordResult(results: Map<string, Result>, line: Result) {
  const prior = results.get(line.operation);
  if (
    prior &&
    (prior.type !== line.type ||
      (prior.type === "committed" && line.type === "committed" && prior.revision !== line.revision))
  ) {
    throw new OperatorError(
      "Conflicting outcomes. Compare the immutable log to the original D1 commit evidence.",
    );
  }
  results.set(line.operation, line);
}

async function scan(env: Env, after: Head | null) {
  const { VAULT } = env;
  const anchor = await watermark(env);
  let reached = !anchor || (!!after && anchor.position <= after.position);
  const object = await VAULT.get(key);
  const tip = object ? await object.json<Head>() : null;
  const results = new Map<string, Result>();
  const hashes = new Map<number, string>();
  const outcomes = new Map<string, { intent: number; result: number }>();
  const committed: (Intent & { revision: number })[] = [];
  const pending: Intent[] = [];
  function match(line: Intent) {
    const result = results.get(line.operation);
    if (!result) pending.push(line);
    else {
      outcomes.set(line.operation, { intent: line.position, result: result.position });
      if (result.type === "committed") {
        if (result.revision !== line.generation + 1)
          throw new OperatorError("Invalid commit revision. Check D1 evidence.");
        committed.push({ ...line, revision: result.revision });
      }
    }
    results.delete(line.operation);
  }
  let hash: string | null = tip?.hash ?? null;
  let position = tip?.position ?? 0;
  while (hash && position > (after?.position ?? 0)) {
    const line = await readLink(VAULT, { hash, position });
    hashes.set(position, hash);
    if (anchor?.position === position && anchor.hash === hash) reached = true;
    if (line.type === "intent") {
      match(line);
    } else {
      recordResult(results, line);
    }
    hash = line.previous;
    position--;
  }
  if (!reached)
    throw new OperatorError("Missing D1 ledger watermark. Recover the original R2 head.");
  if (position !== (after?.position ?? 0) || hash !== (after?.hash ?? null) || results.size)
    throw new OperatorError("Incomplete ledger. Keep HQ paused.");
  return {
    tip,
    pending,
    hashes,
    outcomes,
    committed: committed.sort((a, b) => a.revision - b.revision),
  };
}

// Only a fully settled prefix is reusable. Recovery always reads the complete
// chain. Ordinary sweeps avoid rereading every historical authorization.
export async function reconcile(env: Env) {
  const mark = await env.DB.prepare("SELECT epoch,reconciled FROM gate WHERE id=1").first<{
    epoch: number;
    reconciled: string | null;
  }>();
  if (!mark) throw new OperatorError("Missing recovery gate. Verify migrations.");
  const prefix: Head | null = mark.reconciled ? JSON.parse(mark.reconciled) : null;
  const { tip, pending } = await scan(env, prefix);
  if (!pending.length && tip && tip.hash !== prefix?.hash) {
    await env.DB.prepare("UPDATE gate SET reconciled=? WHERE id=1 AND epoch=? AND reconciled IS ?")
      .bind(JSON.stringify(tip), mark.epoch, mark.reconciled)
      .run();
  }
  for (const item of pending) {
    const revision = await env.DB.prepare("SELECT seq FROM revisions WHERE operation=?")
      .bind(item.operation)
      .first<number>("seq");
    if (revision === item.generation + 1) await resolveIntent(env, item.operation, revision);
  }
}
