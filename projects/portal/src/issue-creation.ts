import { assets } from "./codec.ts";
import { type Bindings, type C, deny, id, now, sql } from "./core.ts";
import type { Job } from "./events.ts";
import { mutate } from "./github.ts";

type Issue = { id: string; number: number };
export type Receipt = { request: string; proxy: boolean; local: string[]; mentions: string[] };
type Creation = Job & { kind: "issues"; actor: string; node: string; receipt: Receipt };

export function links(e: Bindings, node: string, body: string) {
  return e.DB.prepare(
    "INSERT OR IGNORE INTO refs SELECT ?,id FROM assets WHERE id IN (SELECT value FROM json_each(?)) AND status='active'",
  ).bind(node, JSON.stringify(assets(body, e.ORIGIN)));
}

// Only the authenticated create path (or its private queue message) can attest authorship.
export async function applyCreation(e: Bindings, job: Creation, body: string) {
  const { actor, node, number, receipt } = job;
  const key = [actor, receipt.request];
  const db = e.DB;
  // A separate receipt survives an aborted Sidecar batch.
  await db
    .prepare(
      "UPDATE issue_creations SET node=?,number=?,pending=? WHERE actor=? AND request=? AND node IS NULL",
    )
    .bind(node, number, JSON.stringify(job), ...key)
    .run();
  await db.batch([
    db
      .prepare(`INSERT INTO sidecars(node,root,kind,number,author,local,targets)
 SELECT node,node,'issues',number,?,?,? FROM issue_creations
 WHERE actor=? AND request=? AND node=? AND applied=0
 ON CONFLICT(node) DO UPDATE SET author=coalesce(sidecars.author,excluded.author),local=excluded.local,targets=excluded.targets`)
      .bind(
        receipt.proxy ? actor : null,
        JSON.stringify(receipt.local),
        JSON.stringify(receipt.mentions),
        ...key,
        node,
      ),
    links(e, node, body),
    db.prepare("UPDATE revisions SET version=version+1"),
    db
      .prepare("UPDATE issue_creations SET applied=1 WHERE actor=? AND request=? AND node=?")
      .bind(...key, node),
  ]);
}

export async function replay(c: C, request: string, fingerprint: string) {
  const row = await sql(
    c,
    "SELECT node AS id,number,fingerprint FROM issue_creations WHERE actor=? AND request=?",
    c.var.member.id,
    request,
  ).first<Issue & { fingerprint: string }>();
  if (!row) return;
  if (row.fingerprint !== fingerprint || !row.id) deny(409);
  return { id: row.id, number: row.number };
}

export async function repair(e: Bindings, job: Job, item: { id: string; body: string }) {
  if (job.kind !== "issues") return;
  if (job.receipt && job.actor && job.node === item.id) {
    const creation: Creation = {
      ...job,
      kind: "issues",
      node: item.id,
      actor: job.actor,
      receipt: job.receipt,
    };
    await applyCreation(e, creation, item.body);
    await acknowledge(e, creation);
    return;
  }
  const pending = await e.DB.prepare(
    "SELECT pending FROM issue_creations WHERE node=? AND applied=0",
  )
    .bind(item.id)
    .first<string>("pending");
  if (pending) await applyCreation(e, JSON.parse(pending), item.body);
}

export async function createIssue(
  c: C,
  token: string,
  input: {
    body: string;
    repositoryId: string;
    title: string;
    issueTypeId: string;
    labelIds: string[];
    assigneeIds: (string | null)[];
  },
  intent: {
    requestId?: string;
    fingerprint: string;
    proxy: boolean;
    local: string[];
    mentions: string[];
    assigned: string[];
  },
) {
  const actor = c.var.member.id;
  const request = intent.requestId ?? id();
  const claimed = await sql(
    c,
    "INSERT OR IGNORE INTO issue_creations(actor,request,fingerprint,created) VALUES(?,?,?,?)",
    actor,
    request,
    intent.fingerprint,
    now(),
  ).run();
  if (!claimed.meta.changes) {
    const previous = await replay(c, request, intent.fingerprint);
    if (!previous) deny(409);
    return previous;
  }
  const { issue } = await mutate<{ issue: Issue }>(token, "createIssue", input, "issue{id number}");
  const job: Creation = {
    kind: "issues",
    node: issue.id,
    number: issue.number,
    actor,
    reason: "create",
    targets: [...intent.mentions, ...intent.assigned],
    receipt: { request, proxy: intent.proxy, local: intent.local, mentions: intent.mentions },
  };
  try {
    await applyCreation(c.env, job, input.body);
  } catch {
    console.error({ event: "issue_sidecar_pending", number: issue.number });
  }
  await deliver(c.env, job);
  return issue;
}
async function deliver(e: Bindings, job: Creation) {
  try {
    await e.EVENTS.send(job);
    await acknowledge(e, job);
  } catch {
    console.error({ event: "issue_delivery_pending", number: job.number });
  }
}
export async function acknowledge(e: Bindings, job: Creation) {
  await e.DB.prepare(
    "UPDATE issue_creations SET pending=NULL WHERE actor=? AND request=? AND node=? AND applied=1",
  )
    .bind(job.actor, job.receipt.request, job.node)
    .run();
}
export async function retryIssues(e: Bindings) {
  const pending = await e.DB.prepare(
    "SELECT pending FROM issue_creations WHERE pending IS NOT NULL ORDER BY created LIMIT 50",
  ).all<{ pending: string }>();
  for (const row of pending.results) await deliver(e, JSON.parse(row.pending));
}
