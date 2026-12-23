import { nativeMentions, strip } from "./codec.ts";
import { type Bindings, send } from "./core.ts";
import type { Job } from "./events.ts";
import { installation } from "./github.ts";
import { links, repair } from "./issue-creation.ts";
import { type Kind, type Post, type Root, thread } from "./upstream.ts";
export function posts(item: Root) {
  return [item, ...item.comments.nodes.flatMap((p) => [p, ...(p.replies?.nodes ?? [])])];
}

export async function refresh(e: Bindings, kind: Kind, item: Root) {
  const statements = [];
  for (const post of posts(item)) {
    statements.push(
      e.DB.prepare("INSERT OR IGNORE INTO sidecars(node,root,kind,number) VALUES(?,?,?,?)").bind(
        post.id,
        item.id,
        kind,
        item.number,
      ),
      links(e, post.id, post.body),
    );
  }
  await e.DB.batch(statements);
}
type Recipient = { name: string; id: string; email: string; github: string; login: string };
async function notify(e: Bindings, item: Root, job: Job, post: Post) {
  const members = (
    await e.DB.prepare(
      "SELECT id,name,email,github,login FROM members LEFT JOIN identities ON member=id WHERE status='active' AND coalesce(notify,coalesce(access,'none')='none')=1",
    ).all<Recipient>()
  ).results;
  const authors = (
    await e.DB.prepare("SELECT node,author FROM sidecars WHERE root=?")
      .bind(item.id)
      .all<{ node: string; author: string }>()
  ).results;
  const owner = (p: Post) =>
    members.find((m) => m.github && m.github === p.author?.id)?.id ??
    authors.find((a) => a.node === p.id)?.author;
  const targets = new Set(job.targets);
  const parent = item.comments.nodes.find((p) => p.replies?.nodes.some((r) => r.id === post.id));
  if ((job.reason === "created" && post.id !== item.id) || job.reason === "comment")
    targets.add(owner(parent ?? item) ?? "");
  if (["closed", "reopened", "state"].includes(job.reason)) targets.add(owner(item) ?? "");
  const body = strip(post.body).body;
  const mentions = new Set(nativeMentions(body, members).targets);
  for (const m of members) {
    if (job.reason === "created" && m.id === owner(post)) continue;
    if (m.id === job.actor || (job.sender && m.github === job.sender)) continue;
    if (
      !targets.has(m.id) &&
      !(job.reason === "assigned" && job.assignee && job.assignee === m.github) &&
      !(["created", "opened", "edited"].includes(job.reason) && mentions.has(m.id))
    )
      continue;
    const locked = await e.DB.prepare("INSERT OR IGNORE INTO unread VALUES(?,?)")
      .bind(m.id, item.id)
      .run();
    if (!locked.meta.changes) continue;
    try {
      await send(
        e,
        m.email,
        `Re: ${item.title.replace(/[\n\r]/g, " ")}`,
        `${body.slice(0, 300)}\n\n${e.ORIGIN}/#${job.kind}/${item.number}`,
      );
    } catch (error) {
      await e.DB.prepare("DELETE FROM unread WHERE member=? AND root=?").bind(m.id, item.id).run();
      throw error;
    }
  }
}
export async function queue(batch: { messages: readonly { body: Job }[] }, e: Bindings) {
  const token = await installation(e);
  for (const { body: job } of batch.messages) {
    const item = await thread(e, token, job.kind, job.number);
    if (
      job.reason === "deleted" &&
      job.node &&
      (!item || !posts(item).some((p) => p.id === job.node))
    ) {
      await e.DB.prepare(
        "DELETE FROM refs WHERE node=? OR node IN (SELECT node FROM sidecars WHERE root=?)",
      )
        .bind(job.node, job.node)
        .run();
    }
    if (!item) {
      if (job.receipt && job.node && job.actor)
        await e.DB.prepare(
          "UPDATE issue_creations SET pending=NULL WHERE actor=? AND request=? AND node=?",
        )
          .bind(job.actor, job.receipt.request, job.node)
          .run();
      continue;
    }
    await repair(e, job, item);
    await refresh(e, job.kind, item);
    const post = posts(item).find((p) => p.id === job.node);
    if (post) await notify(e, item, job, post);
  }
}
