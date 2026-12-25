import { type Bindings, type C, deny, hash, id, now, sql } from "./core.ts";
import type { Job } from "./events.ts";
import { MutationRejected, mutate } from "./github.ts";
import type { Kind } from "./upstream.ts";

type Result = { id: string; number: number };

export type Receipt = {
  request: string;
  root: string;
  labelIds?: string[];
  assigned: string[];
  mentions: string[];
};

type Confirmed = Job & { actor: string; node: string; receipt: Receipt };
export type SubmissionKey = { request: string; fingerprint: string };

async function replay(c: C, key: SubmissionKey) {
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

export async function prepareSubmission(c: C, input: { requestId?: string }) {
  const key: SubmissionKey = {
    request: input.requestId ?? id(),
    fingerprint: await hash(c.env, JSON.stringify([c.req.path, input])),
  };
  return { key, previous: input.requestId ? await replay(c, key) : undefined };
}

// Receipt persistence must survive a failed Sidecar batch.
async function rememberReceipt(e: Bindings, job: Confirmed) {
  await e.DB.prepare(
    `UPDATE submissions SET root=?,node=?,number=?,pending=?,labeling=?
     WHERE actor=? AND request=? AND node IS NULL`,
  )
    .bind(
      job.receipt.root,
      job.node,
      job.number,
      JSON.stringify(job),
      job.receipt.labelIds?.length ? 1 : 0,
      job.actor,
      job.receipt.request,
    )
    .run();
}

async function applyConfirmed(e: Bindings, job: Confirmed) {
  const { actor, node, receipt } = job;
  const key = [actor, receipt.request, node];
  const statements: D1PreparedStatement[] = [
    e.DB.prepare(
      `INSERT INTO sidecars(node,root,kind,number,author,mentions)
       SELECT node,root,?,number,?,? FROM submissions
       WHERE actor=? AND request=? AND node=? AND applied=0
       ON CONFLICT(node) DO UPDATE SET
         author=coalesce(sidecars.author, excluded.author),
         mentions=CASE WHEN sidecars.mentions_seq=0 THEN excluded.mentions ELSE sidecars.mentions END`,
    ).bind(job.kind, actor, JSON.stringify(receipt.mentions), ...key),
  ];

  // Apply initial Assignments only if no explicit Portal Assignment update has already occurred.
  for (const assignee of receipt.assigned) {
    statements.push(
      e.DB.prepare(
        `INSERT OR IGNORE INTO assignments(node,member)
         SELECT s.node, ? FROM sidecars s
         JOIN submissions sub ON sub.node = s.node
         WHERE sub.actor=? AND sub.request=? AND sub.node=? AND sub.applied=0 AND s.assigned_seq=0`,
      ).bind(assignee, ...key),
    );
  }

  statements.push(
    e.DB.prepare("UPDATE submissions SET applied=1 WHERE actor=? AND request=? AND node=?").bind(
      ...key,
    ),
  );
  await e.DB.batch(statements);
}

async function applyLabels(e: Bindings, job: Confirmed, token?: string) {
  const labelIds = job.receipt.labelIds;
  if (!token || !labelIds?.length) return;
  const key = [job.actor, job.receipt.request];
  if (
    !(await e.DB.prepare("SELECT 1 FROM submissions WHERE actor=? AND request=? AND labeling=1")
      .bind(...key)
      .first())
  ) {
    return;
  }
  await mutate(token, "addLabelsToLabelable", { labelableId: job.node, labelIds });
  await e.DB.prepare("UPDATE submissions SET labeling=0 WHERE actor=? AND request=?")
    .bind(...key)
    .run();
}

async function acknowledgeReceipt(e: Bindings, job: Confirmed) {
  await e.DB.prepare(
    "UPDATE submissions SET pending=NULL WHERE actor=? AND request=? AND node=? AND applied=1 AND labeling=0",
  )
    .bind(job.actor, job.receipt.request, job.node)
    .run();
}

async function deliverConfirmed(e: Bindings, job: Confirmed) {
  try {
    await e.EVENTS.send(job);
  } catch {
    console.error({ event: "enqueue_failed", node: job.node });
    return false;
  }
  try {
    await acknowledgeReceipt(e, job);
  } catch {
    console.error({ event: "ack_failed", node: job.node });
  }
  return true;
}

function isConfirmed(job: Job): job is Confirmed {
  return !!(job.receipt && job.actor && job.node);
}

export async function retainBatch(e: Bindings, jobs: readonly Job[]) {
  for (const job of jobs) {
    if (isConfirmed(job)) await rememberReceipt(e, job);
  }
}

export async function repairConfirmed(e: Bindings, job: Job, token: string, root?: string) {
  if (isConfirmed(job)) {
    await applyConfirmed(e, job);
    await applyLabels(e, job, root === job.node ? token : undefined);
    await acknowledgeReceipt(e, job);
  }
  if (!root) return;
  const rows = await e.DB.prepare(
    "SELECT pending FROM submissions WHERE root=? AND applied=0 AND pending IS NOT NULL",
  )
    .bind(root)
    .all<{ pending: string }>();
  for (const row of rows.results) {
    await applyConfirmed(e, JSON.parse(row.pending));
  }
}

export async function dispatchOutboxEntry(e: Bindings, sequence: number, job: Job) {
  try {
    await e.EVENTS.send(job);
  } catch {
    console.error({ event: "enqueue_failed", node: job.node });
    return;
  }
  try {
    await e.DB.prepare("DELETE FROM outbox WHERE sequence=?").bind(sequence).run();
  } catch {
    console.error({ event: "ack_failed", node: job.node });
  }
}

// Never fail an already-confirmed GitHub write because of local outbox or Queue errors.
export async function enqueueNotification(e: Bindings, job: Job) {
  let sequence: number | undefined;
  try {
    const row = await e.DB.prepare("INSERT INTO outbox(payload) VALUES(?) RETURNING sequence")
      .bind(JSON.stringify(job))
      .first<{ sequence: number }>();
    sequence = row?.sequence;
  } catch {
    console.error({ event: "outbox_failed", node: job.node });
  }
  if (sequence !== undefined) {
    await dispatchOutboxEntry(e, sequence, job);
    return;
  }
  try {
    await e.EVENTS.send(job);
  } catch {
    console.error({ event: "enqueue_failed", node: job.node });
  }
}

export async function retryPending(e: Bindings) {
  const failures: unknown[] = [];

  const subRows = await e.DB.prepare(
    `UPDATE submissions SET attempted=(SELECT coalesce(max(attempted),0)+1 FROM submissions WHERE pending IS NOT NULL)
     WHERE sequence IN (SELECT sequence FROM submissions WHERE pending IS NOT NULL ORDER BY attempted,sequence LIMIT 50)
     RETURNING sequence,pending,applied`,
  ).all<{ sequence: number; pending: string; applied: number }>();

  for (const row of subRows.results.sort((a, b) => a.sequence - b.sequence)) {
    try {
      const job: Confirmed = JSON.parse(row.pending);
      if (!row.applied) await applyConfirmed(e, job);
      await deliverConfirmed(e, job);
    } catch (error) {
      failures.push(error);
    }
  }

  const outboxRows = await e.DB.prepare(
    `UPDATE outbox SET attempted=(SELECT coalesce(max(attempted),0)+1 FROM outbox)
     WHERE sequence IN (SELECT sequence FROM outbox ORDER BY attempted,sequence LIMIT 50)
     RETURNING sequence,payload`,
  ).all<{ sequence: number; payload: string }>();

  for (const row of outboxRows.results.sort((a, b) => a.sequence - b.sequence)) {
    try {
      const job: Job = JSON.parse(row.payload);
      await e.EVENTS.send(job);
      await e.DB.prepare("DELETE FROM outbox WHERE sequence=?").bind(row.sequence).run();
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length) throw new AggregateError(failures, "Incomplete Contribution recovery");
}

export async function confirmCreation(
  c: C,
  key: SubmissionKey,
  intent: {
    kind: Kind;
    root?: string;
    labels?: { token: string; ids: string[] };
    mentions: string[];
    assigned: string[];
  },
  write: () => Promise<Result>,
) {
  const actor = c.var.member.id;
  const claimed = await sql(
    c,
    "INSERT OR IGNORE INTO submissions(actor,request,fingerprint,created) VALUES(?,?,?,?)",
    actor,
    key.request,
    key.fingerprint,
    now(),
  ).run();
  if (!claimed.meta.changes) return (await replay(c, key)) ?? deny(409);

  const result = await write().catch(async (error) => {
    if (error instanceof MutationRejected) {
      await sql(
        c,
        "DELETE FROM submissions WHERE actor=? AND request=? AND node IS NULL",
        actor,
        key.request,
      ).run();
    }
    throw error;
  });
  if (!result?.id) deny(502);

  const job: Confirmed = {
    kind: intent.kind,
    node: result.id,
    number: result.number,
    actor,
    reason: intent.root ? "comment" : "create",
    targets: [...new Set([...intent.mentions, ...intent.assigned])],
    receipt: {
      request: key.request,
      root: intent.root ?? result.id,
      labelIds: intent.labels?.ids,
      assigned: intent.assigned,
      mentions: intent.mentions,
    },
  };

  let retained = false;
  try {
    await rememberReceipt(c.env, job);
    retained = true;
    await applyConfirmed(c.env, job);
    await applyLabels(c.env, job, intent.labels?.token);
  } catch {
    console.error({ event: retained ? "followup_pending" : "receipt_failed", node: job.node });
  }

  const sent = await deliverConfirmed(c.env, job);
  if (!retained && !sent) {
    console.error({ event: "recovery_required", node: job.node, request: key.request });
    return { ...result, recoveryRequired: true };
  }
  return result;
}
