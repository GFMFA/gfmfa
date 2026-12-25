import { nativeMentions } from "./codec.ts";
import { resolveAuthor } from "./collaboration.ts";
import { repairConfirmed, retainBatch } from "./confirmations.ts";
import { type Bindings, now, send } from "./core.ts";
import type { Job } from "./events.ts";
import { appBotLogin, installation } from "./github.ts";
import {
  type Contribution,
  flattenContributions,
  type Kind,
  type RootThread,
  thread,
} from "./upstream.ts";

export async function refreshSidecars(e: Bindings, kind: Kind, rootThread: RootThread) {
  const statements = flattenContributions(rootThread).map((contribution) =>
    e.DB.prepare("INSERT OR IGNORE INTO sidecars(node,root,kind,number) VALUES(?,?,?,?)").bind(
      contribution.id,
      rootThread.id,
      kind,
      rootThread.number,
    ),
  );
  if (statements.length) await e.DB.batch(statements);
}

type Recipient = {
  id: string;
  name: string;
  email: string;
  notify: number;
  github: string | null;
  login: string | null;
};

type SidecarMeta = {
  node: string;
  author: string | null;
  last_actor: string | null;
  last_action: string | null;
  last_action_at: number | null;
};

function collectTargets(
  rootThread: RootThread,
  job: Job,
  contribution: Contribution,
  owner: (p: Contribution) => string | undefined,
  assignees: Set<string>,
) {
  const targets = new Set(job.targets ?? []);
  const parent = rootThread.comments.nodes.find((p) =>
    p.replies?.nodes.some((r) => r.id === contribution.id),
  );
  if ((job.reason === "created" && contribution.id !== rootThread.id) || job.reason === "comment") {
    const parentOwner = owner(parent ?? rootThread);
    if (parentOwner) targets.add(parentOwner);
  }
  if (["closed", "reopened", "state"].includes(job.reason)) {
    const rootOwner = owner(rootThread);
    if (rootOwner) targets.add(rootOwner);
    for (const memberId of assignees) targets.add(memberId);
  }
  return targets;
}

async function deliverNotice(
  e: Bindings,
  rootThread: RootThread,
  job: Job,
  contribution: Contribution,
  recipient: Recipient,
) {
  const locked = await e.DB.prepare("INSERT OR IGNORE INTO unread VALUES(?,?)")
    .bind(recipient.id, rootThread.id)
    .run();
  if (!locked.meta.changes) return;
  try {
    await send(
      e,
      recipient.email,
      `Re: ${rootThread.title.replace(/[\n\r]/g, " ")}`,
      `${contribution.body.slice(0, 300)}\n\n${e.ORIGIN}/#${job.kind}/${rootThread.number}`,
    );
  } catch (error) {
    await e.DB.prepare("DELETE FROM unread WHERE member=? AND root=?")
      .bind(recipient.id, rootThread.id)
      .run();
    throw error;
  }
}

async function isPortalAppSender(e: Bindings, job: Job) {
  if (job.actor || job.senderType !== "Bot" || !job.senderLogin) return false;
  return job.senderLogin.toLowerCase() === (await appBotLogin(e)).toLowerCase();
}

function resolveEchoActor(job: Job, sidecar: SidecarMeta | undefined, appSender: boolean) {
  if (job.actor) return job.actor;
  if (!appSender) return undefined;
  if (
    sidecar?.last_actor &&
    sidecar.last_action === job.reason &&
    sidecar.last_action_at !== null &&
    sidecar.last_action_at >= now() - 600
  ) {
    return sidecar.last_actor;
  }
  return undefined;
}

async function notify(e: Bindings, rootThread: RootThread, job: Job, contribution: Contribution) {
  const [membersRes, sidecarsRes, assigneesRes] = await e.DB.batch([
    e.DB.prepare(
      `SELECT m.id,m.name,m.email,m.notify,i.github,i.login
       FROM members m LEFT JOIN identities i ON i.member=m.id
       WHERE m.status='active'`,
    ),
    e.DB.prepare(
      "SELECT node,author,last_actor,last_action,last_action_at FROM sidecars WHERE root=?",
    ).bind(rootThread.id),
    e.DB.prepare(
      `SELECT a.member FROM assignments a
       JOIN members m ON m.id=a.member AND m.status='active'
       WHERE a.node=?`,
    ).bind(rootThread.id),
  ]);
  const members = membersRes.results as Recipient[];
  const sidecars = sidecarsRes.results as SidecarMeta[];
  const assignees = new Set((assigneesRes.results as { member: string }[]).map((r) => r.member));

  const owner = (p: Contribution) =>
    resolveAuthor(
      p,
      members,
      sidecars.find((s) => s.node === p.id),
    )?.id;

  const sidecar = sidecars.find((s) => s.node === contribution.id);
  const appSender = await isPortalAppSender(e, job);
  if (appSender) {
    // Portal already dispatches notifications for its own creations, edits, and state changes.
    if ((job.reason === "created" || job.reason === "opened") && sidecar?.author) {
      return;
    }
    if (resolveEchoActor(job, sidecar, true) && sidecar?.last_action_at !== null && sidecar) {
      await e.DB.prepare(
        "UPDATE sidecars SET last_action=NULL WHERE node=? AND last_action=? AND last_action_at=?",
      )
        .bind(sidecar.node, sidecar.last_action, sidecar.last_action_at)
        .run();
      return;
    }
  }

  const targets = collectTargets(rootThread, job, contribution, owner, assignees);
  const mentions = new Set(nativeMentions(contribution.body, members).targets);
  const postOwner = job.reason === "created" ? owner(contribution) : undefined;
  const actingMember = resolveEchoActor(job, sidecar, appSender);
  const allowMention = ["created", "opened", "edited"].includes(job.reason);

  for (const m of members) {
    if (!m.notify) continue;
    if (m.id === postOwner || m.id === actingMember || (job.sender && m.github === job.sender)) {
      continue;
    }
    if (!targets.has(m.id) && !(allowMention && mentions.has(m.id))) continue;
    await deliverNotice(e, rootThread, job, contribution, m);
  }
}

export async function queue(batch: { messages: readonly { body: Job }[] }, e: Bindings) {
  // Queue may hold the only confirmed mapping; persist the whole batch before upstream reads.
  await retainBatch(
    e,
    batch.messages.map((m) => m.body),
  );
  const token = await installation(e);
  for (const { body: job } of batch.messages) {
    const rootThread = await thread(e, token, job.kind, job.number);
    await repairConfirmed(e, job, token, rootThread?.id);
    if (!rootThread) continue;
    await refreshSidecars(e, job.kind, rootThread);
    const contribution = flattenContributions(rootThread).find((p) => p.id === job.node);
    if (contribution) await notify(e, rootThread, job, contribution);
  }
}
