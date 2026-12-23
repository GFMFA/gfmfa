import { assets } from "./codec.ts";
import { type Bindings, type C, deny, hash, id, now, sql } from "./core.ts";
import type { Job } from "./events.ts";
import { MutationRejected, mutate } from "./github.ts";
import type { Kind } from "./upstream.ts";

type Result = { id: string; number: number };
export type Receipt = {
  request: string;
  root: string;
  labelIds?: string[];
  proxy: boolean;
  local: string[];
  mentions: string[];
};
type Confirmed = Job & { actor: string; node: string; receipt: Receipt };
export type Key = { request: string; fingerprint: string };

export function links(e: Bindings, node: string, body: string) {
  return e.DB.prepare(
    "INSERT OR IGNORE INTO refs SELECT ?,id FROM assets WHERE id IN (SELECT value FROM json_each(?)) AND status='active'",
  ).bind(node, JSON.stringify(assets(body, e.ORIGIN)));
}

async function replay(c: C, key: Key) {
  const row = await sql(
    c,
    "SELECT node AS id,number,fingerprint FROM submissions WHERE actor=? AND request=?",
    c.var.member.id,
    key.request,
  ).first<Result & { fingerprint: string }>();
  if (!row) return;
  if (row.fingerprint !== key.fingerprint || !row.id) deny(409);
  return { id: row.id, number: row.number };
}
export async function submission(c: C, input: { requestId?: string }) {
  const key = {
    request: input.requestId ?? id(),
    fingerprint: await hash(c.env, JSON.stringify([c.req.path, input])),
  };
  return { key, previous: input.requestId ? await replay(c, key) : undefined };
}

// This write must survive a failed Sidecar batch. Never reconstruct authority from Markdown.
async function remember(e: Bindings, job: Confirmed) {
  await e.DB.prepare(`UPDATE submissions SET root=?,node=?,number=?,pending=?,labeling=?
    WHERE actor=? AND request=? AND node IS NULL`)
    .bind(
      job.receipt.root,
      job.node,
      job.number,
      JSON.stringify(job),
      !!job.receipt.labelIds?.length,
      job.actor,
      job.receipt.request,
    )
    .run();
}
async function apply(e: Bindings, job: Confirmed, body?: string) {
  const { actor, node, receipt } = job;
  const key = [actor, receipt.request, node];
  const assignment = job.reason === "assign" || job.reason === "create";
  const statements: D1PreparedStatement[] = [];
  if (job.reason !== "state")
    statements.push(
      e.DB.prepare(`INSERT INTO sidecars(node,root,kind,number,author,local,targets,revised,assigned)
      SELECT node,root,?,number,?,?,?,sequence,CASE WHEN ? THEN sequence ELSE 0 END FROM submissions
      WHERE actor=? AND request=? AND node=? AND applied=0
      ON CONFLICT(node) DO UPDATE SET author=coalesce(sidecars.author,excluded.author),
      local=CASE WHEN sidecars.assigned<excluded.assigned THEN excluded.local ELSE sidecars.local END,
      assigned=max(sidecars.assigned,excluded.assigned),
      revised=max(sidecars.revised,excluded.revised),
      targets=CASE WHEN sidecars.revised<excluded.revised THEN excluded.targets ELSE sidecars.targets END`).bind(
        job.kind,
        receipt.proxy ? actor : null,
        JSON.stringify(receipt.local),
        JSON.stringify(receipt.mentions),
        assignment,
        ...key,
      ),
    );
  if (body) statements.push(links(e, node, body));
  await e.DB.batch([
    ...statements,
    e.DB.prepare(`UPDATE revisions SET version=version+1
      WHERE EXISTS(SELECT 1 FROM submissions WHERE actor=? AND request=? AND node=? AND applied=0)`).bind(
      ...key,
    ),
    e.DB.prepare(
      "UPDATE submissions SET applied=1,busy=NULL WHERE actor=? AND request=? AND node=?",
    ).bind(...key),
  ]);
}
async function labels(e: Bindings, job: Confirmed, token?: string) {
  const labelIds = job.receipt.labelIds;
  if (!token || !labelIds?.length) return;
  const key = [job.actor, job.receipt.request];
  if (
    !(await e.DB.prepare("SELECT 1 FROM submissions WHERE actor=? AND request=? AND labeling=1")
      .bind(...key)
      .first())
  )
    return;
  await mutate(token, "addLabelsToLabelable", { labelableId: job.node, labelIds });
  await e.DB.prepare("UPDATE submissions SET labeling=0 WHERE actor=? AND request=?")
    .bind(...key)
    .run();
}
async function acknowledge(e: Bindings, job: Confirmed) {
  await e.DB.prepare(
    "UPDATE submissions SET pending=NULL WHERE actor=? AND request=? AND node=? AND applied=1 AND labeling=0",
  )
    .bind(job.actor, job.receipt.request, job.node)
    .run();
}
async function deliver(e: Bindings, job: Confirmed) {
  try {
    await e.EVENTS.send(job);
  } catch {
    console.error({ event: "enqueue_failed", node: job.node });
    return false;
  }
  try {
    await acknowledge(e, job);
  } catch {
    console.error({ event: "ack_failed", node: job.node });
  }
  return true;
}

function confirmed(job: Job): job is Confirmed {
  return !!(job.receipt && job.actor && job.node);
}
export async function retain(e: Bindings, job: Job) {
  if (confirmed(job)) await remember(e, job);
}
export async function repair(e: Bindings, job: Job, token: string, root?: string) {
  if (confirmed(job)) {
    await apply(e, job);
    await labels(e, job, root === job.node ? token : undefined);
    await acknowledge(e, job);
  }
  if (!root) return;
  const rows = await e.DB.prepare(
    "SELECT pending FROM submissions WHERE root=? AND applied=0 AND pending IS NOT NULL",
  )
    .bind(root)
    .all<{ pending: string }>();
  for (const row of rows.results) await apply(e, JSON.parse(row.pending));
}
// Only a complete upstream scan retires stale change leases. Creation keys never expire here.
export function releaseChanges(e: Bindings, cutoff: number) {
  const stale = "busy IS NOT NULL AND node IS NULL AND created<?";
  return [
    e.DB.prepare(`UPDATE sidecars SET revised=max(revised,(SELECT sequence FROM submissions WHERE busy=sidecars.node))
      WHERE node IN (SELECT busy FROM submissions WHERE ${stale})`).bind(cutoff),
    e.DB.prepare(`UPDATE submissions SET busy=NULL WHERE ${stale}`).bind(cutoff),
  ];
}
export async function retrySubmissions(e: Bindings) {
  const rows =
    await e.DB.prepare(`UPDATE submissions SET attempted=(SELECT max(attempted)+1 FROM submissions WHERE pending IS NOT NULL)
    WHERE sequence IN (SELECT sequence FROM submissions WHERE pending IS NOT NULL ORDER BY attempted,sequence LIMIT 50)
    RETURNING sequence,pending,applied`).all<{
      sequence: number;
      pending: string;
      applied: number;
    }>();
  const failures: unknown[] = [];
  for (const row of rows.results.sort((a, b) => a.sequence - b.sequence)) {
    try {
      const job: Confirmed = JSON.parse(row.pending);
      if (!row.applied) await apply(e, job);
      await deliver(e, job);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Incomplete Contribution recovery");
}

type Change = {
  kind: Kind;
  root: string;
  node: string;
  number: number;
  reason: "edit" | "assign" | "state";
  body?: string;
  local?: string[];
  mentions?: string[];
  assigned?: string[];
  revised?: number;
};
export function change(c: C, intent: Change, write: () => Promise<unknown>) {
  return submit(
    c,
    { request: id(), fingerprint: intent.reason },
    {
      kind: intent.kind,
      root: intent.root,
      proxy: false,
      body: intent.body,
      local: intent.local ?? [],
      mentions: intent.mentions ?? [],
      assigned: intent.assigned ?? [],
      change: intent,
    },
    async () => {
      await write();
      return { id: intent.node, number: intent.number };
    },
  );
}

export async function submit(
  c: C,
  key: Key,
  intent: {
    kind: Kind;
    labels?: { token: string; ids: string[] };
    root?: string;
    proxy: boolean;
    change?: Change;
    body?: string;
    local: string[];
    mentions: string[];
    assigned: string[];
  },
  write: () => Promise<Result>,
) {
  const actor = c.var.member.id;
  const busy = intent.change?.node ?? null;
  const version = intent.change?.revised ?? null;
  const claimed = await sql(
    c,
    `INSERT OR IGNORE INTO submissions(actor,request,fingerprint,created,busy)
    SELECT ?,?,?,?,? WHERE ? IS NULL OR coalesce((SELECT revised FROM sidecars WHERE node=?),0)=?`,
    actor,
    key.request,
    key.fingerprint,
    now(),
    busy,
    version,
    busy,
    version,
  ).run();
  if (!claimed.meta.changes) return (await replay(c, key)) ?? deny(409);
  const result = await write().catch(async (error) => {
    if (error instanceof MutationRejected)
      await sql(
        c,
        "DELETE FROM submissions WHERE actor=? AND request=? AND node IS NULL",
        actor,
        key.request,
      ).run();
    throw error;
  });
  if (!result?.id) deny(502);
  const job: Confirmed = {
    kind: intent.kind,
    node: result.id,
    number: result.number,
    actor,
    reason: intent.change?.reason ?? (intent.root ? "comment" : "create"),
    targets: [...intent.mentions, ...intent.assigned],
    receipt: {
      request: key.request,
      labelIds: intent.labels?.ids,
      root: intent.root ?? result.id,
      proxy: intent.proxy,
      local: intent.local,
      mentions: intent.mentions,
    },
  };
  let retained = false;
  try {
    await remember(c.env, job);
    retained = true;
    await apply(c.env, job, intent.body);
    await labels(c.env, job, intent.labels?.token);
  } catch {
    console.error({ event: retained ? "followup_pending" : "receipt_failed", node: job.node });
  }
  const sent = await deliver(c.env, job);
  if (!retained && !sent) {
    console.error({ event: "recovery_required", node: job.node, request: key.request });
    return { ...result, recoveryRequired: true };
  }
  return result;
}
