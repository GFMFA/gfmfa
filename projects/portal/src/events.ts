import { type C, deny, now, sql } from "./core.ts";
import type { Kind } from "./upstream.ts";
export type Job = {
  kind: Kind;
  number: number;
  node?: string;
  reason: string;
  actor?: string;
  targets?: string[];
  receipt?: import("./submissions.ts").Receipt;
  assignee?: string;
  sender?: string;
};
export async function webhook(c: C) {
  const delivery = c.req.header("X-GitHub-Delivery");
  const signature = c.req.header("X-Hub-Signature-256");
  if (!delivery || !signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) deny();
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(c.env.WEBHOOK),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const raw = await c.req.arrayBuffer();
  const digest = Uint8Array.from(signature.slice(7).match(/../g) ?? [], (s) =>
    Number.parseInt(s, 16),
  );
  if (!(await crypto.subtle.verify("HMAC", key, digest, raw))) deny();
  const data = JSON.parse(new TextDecoder().decode(raw));
  if (data.repository?.full_name !== c.env.REPO) deny();
  const saved = await sql(c, "INSERT OR IGNORE INTO deliveries VALUES(?,?)", delivery, now()).run();
  if (!saved.meta.changes) return c.json({});
  try {
    await c.env.DB.batch([
      sql(c, "DELETE FROM cache WHERE key='templates'"),
      sql(c, "UPDATE revisions SET version=version+1"),
    ]);
    const root = data.issue ?? data.discussion;
    if (root && !data.issue?.pull_request)
      await c.env.EVENTS.send({
        kind: data.issue ? "issues" : "discussions",
        number: root.number,
        node: data.comment?.node_id ?? root.node_id,
        reason: data.action,
        sender: data.sender?.node_id,
        assignee: data.assignee?.node_id,
      });
  } catch (error) {
    await sql(c, "DELETE FROM deliveries WHERE id=?", delivery).run();
    throw error;
  }
  return c.json({});
}
