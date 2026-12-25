import { nativeMentions } from "./codec.ts";
import { repairConfirmed, retainBatch } from "./confirmations.ts";
import { type Bindings, send } from "./core.ts";
import type { Job } from "./events.ts";
import { installation } from "./github.ts";
import { flattenPosts, type Kind, type Post, type Root, thread } from "./upstream.ts";

export async function refreshSidecars(e: Bindings, kind: Kind, item: Root) {
  const statements = flattenPosts(item).map((post) =>
    e.DB.prepare("INSERT OR IGNORE INTO sidecars(node,root,kind,number) VALUES(?,?,?,?)").bind(
      post.id,
      item.id,
      kind,
      item.number,
    ),
  );
  if (statements.length) await e.DB.batch(statements);
}

type Recipient = {
  id: string;
  name: string;
  email: string;
  github: string | null;
  login: string | null;
};

function collectTargets(
  item: Root,
  job: Job,
  post: Post,
  owner: (p: Post) => string | undefined,
  assignees: Set<string>,
) {
  const targets = new Set(job.targets ?? []);
  const parent = item.comments.nodes.find((p) => p.replies?.nodes.some((r) => r.id === post.id));
  if ((job.reason === "created" && post.id !== item.id) || job.reason === "comment") {
    const parentOwner = owner(parent ?? item);
    if (parentOwner) targets.add(parentOwner);
  }
  if (["closed", "reopened", "state"].includes(job.reason)) {
    const rootOwner = owner(item);
    if (rootOwner) targets.add(rootOwner);
    for (const memberId of assignees) targets.add(memberId);
  }
  return targets;
}

async function deliverNotice(e: Bindings, item: Root, job: Job, post: Post, recipient: Recipient) {
  const locked = await e.DB.prepare("INSERT OR IGNORE INTO unread VALUES(?,?)")
    .bind(recipient.id, item.id)
    .run();
  if (!locked.meta.changes) return;
  try {
    await send(
      e,
      recipient.email,
      `Re: ${item.title.replace(/[\n\r]/g, " ")}`,
      `${post.body.slice(0, 300)}\n\n${e.ORIGIN}/#${job.kind}/${item.number}`,
    );
  } catch (error) {
    await e.DB.prepare("DELETE FROM unread WHERE member=? AND root=?")
      .bind(recipient.id, item.id)
      .run();
    throw error;
  }
}

async function notify(e: Bindings, item: Root, job: Job, post: Post) {
  const [membersRes, authorsRes, assigneesRes] = await e.DB.batch([
    e.DB.prepare(
      `SELECT m.id,m.name,m.email,i.github,i.login
       FROM members m LEFT JOIN identities i ON i.member=m.id
       WHERE m.status='active' AND m.notify=1`,
    ),
    e.DB.prepare("SELECT node,author FROM sidecars WHERE root=?").bind(item.id),
    e.DB.prepare(
      `SELECT a.member FROM assignments a
       JOIN members m ON m.id=a.member AND m.status='active'
       WHERE a.node=?`,
    ).bind(item.id),
  ]);
  const members = membersRes.results as Recipient[];
  const authors = authorsRes.results as { node: string; author: string | null }[];
  const assignees = new Set((assigneesRes.results as { member: string }[]).map((r) => r.member));

  const owner = (p: Post) =>
    members.find((m) => m.github && m.github === p.author?.id)?.id ??
    authors.find((a) => a.node === p.id)?.author ??
    undefined;

  const targets = collectTargets(item, job, post, owner, assignees);
  const mentions = new Set(nativeMentions(post.body, members).targets);
  const postOwner = job.reason === "created" ? owner(post) : undefined;
  const allowMention = ["created", "opened", "edited"].includes(job.reason);

  for (const m of members) {
    if (m.id === postOwner || m.id === job.actor || (job.sender && m.github === job.sender)) {
      continue;
    }
    if (!targets.has(m.id) && !(allowMention && mentions.has(m.id))) continue;
    await deliverNotice(e, item, job, post, m);
  }
}

export async function queue(batch: { messages: readonly { body: Job }[] }, e: Bindings) {
  // Queue may hold the only confirmed mapping. Persist the whole batch before any upstream reads.
  await retainBatch(
    e,
    batch.messages.map((m) => m.body),
  );
  const token = await installation(e);
  for (const { body: job } of batch.messages) {
    const item = await thread(e, token, job.kind, job.number);
    await repairConfirmed(e, job, token, item?.id);
    if (!item) continue;
    await refreshSidecars(e, job.kind, item);
    const post = flattenPosts(item).find((p) => p.id === job.node);
    if (post) await notify(e, item, job, post);
  }
}
