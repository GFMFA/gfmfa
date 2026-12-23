import { assets } from "./codec.ts";
import { type Bindings, id, now } from "./core.ts";
import { drive, files } from "./drive.ts";
import { installation } from "./github.ts";
import { retryIssues } from "./issue-creation.ts";
import { posts } from "./refresh.ts";
import { type Kind, list, thread } from "./upstream.ts";

async function scan(e: Bindings, token: string, run: string, kind: Kind) {
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (;;) {
    const page = await list(e, token, kind, cursor);
    for (const row of page.nodes) {
      const item = await thread(e, token, kind, row.number);
      if (!item || item.id !== row.id || seen.has(item.id))
        throw Error("Changed during reconciliation");
      seen.add(item.id);
      const records = posts(item).map((post) => {
        if (post.replies?.pageInfo.hasNextPage) throw Error("Incomplete replies");
        return e.DB.prepare("INSERT INTO scans VALUES(?,?,?,?,?,?,?)").bind(
          run,
          post.id,
          item.id,
          kind,
          item.number,
          JSON.stringify(assets(post.body, e.ORIGIN)),
          now(),
        );
      });
      await e.DB.batch(records);
    }
    if (!page.pageInfo.hasNextPage) {
      if (seen.size !== page.totalCount) throw Error("Incomplete thread list");
      return;
    }
    cursor = page.pageInfo.endCursor;
  }
}
const unheld =
  "folder_id IS NULL AND NOT EXISTS(SELECT 1 FROM members WHERE avatar=assets.id AND status='active') AND NOT EXISTS(SELECT 1 FROM refs WHERE asset=assets.id)";
const stable = "(SELECT version FROM revisions WHERE id=1)=?";
async function collect(e: Bindings, version: number) {
  const cutoff = now() - Number(e.GRACE);
  const filesToTrash = await e.DB.prepare(
    `SELECT id,drive FROM assets WHERE status='active' AND orphan<? AND ${unheld} AND ${stable} LIMIT 50`,
  )
    .bind(cutoff, version)
    .all<{ id: string; drive: string }>();
  for (const asset of filesToTrash.results) {
    const claim = await e.DB.prepare(
      `UPDATE assets SET status='trashing',claimed=? WHERE id=? AND status='active' AND orphan<? AND ${unheld} AND ${stable}`,
    )
      .bind(now(), asset.id, cutoff, version)
      .run();
    if (!claim.meta.changes) continue;
    await drive(e, `${files}/${asset.drive}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    await e.DB.prepare("UPDATE assets SET status='trashed',claimed=NULL WHERE id=?")
      .bind(asset.id)
      .run();
  }
}
async function recover(e: Bindings) {
  const pending = await e.DB.prepare(
    "SELECT id,drive,claimed FROM assets WHERE status='trashing' AND claimed<? LIMIT 50",
  )
    .bind(now() - 3600)
    .all<{ id: string; drive: string; claimed: number }>();
  for (const file of pending.results) {
    const response = await drive(e, `${files}/${file.drive}?fields=trashed`);
    const { trashed } = await response.json<{ trashed: boolean }>();
    if (typeof trashed !== "boolean") throw Error("Unknown Drive state");
    await e.DB.prepare(
      "UPDATE assets SET status=?,claimed=NULL WHERE id=? AND status='trashing' AND claimed=?",
    )
      .bind(trashed ? "trashed" : "active", file.id, file.claimed)
      .run();
  }
}
export async function scheduled(_controller: unknown, e: Bindings) {
  await retryIssues(e);
  const run = id();
  const token = await installation(e);
  const version = await e.DB.prepare("SELECT version FROM revisions WHERE id=1").first<number>(
    "version",
  );
  if (version === null) throw Error("Missing revision");
  await e.DB.batch(
    ["sessions", "oauth", "challenges"]
      .map((table) => e.DB.prepare(`DELETE FROM ${table} WHERE expires<?`).bind(now()))
      .concat([
        e.DB.prepare("DELETE FROM limits WHERE until<?").bind(now()),
        e.DB.prepare("DELETE FROM deliveries WHERE received<?").bind(now() - 604800),
        e.DB.prepare("DELETE FROM scans WHERE created<?").bind(now() - 86400),
        e.DB.prepare("DELETE FROM assets WHERE status='uploading' AND orphan<?").bind(
          now() - 604800,
        ),
      ]),
  );
  await recover(e);
  await scan(e, token, run, "issues");
  await scan(e, token, run, "discussions");
  await e.DB.batch([
    e.DB.prepare(
      "INSERT OR IGNORE INTO sidecars(node,root,kind,number) SELECT node,root,kind,number FROM scans WHERE run=?",
    ).bind(run),
    e.DB.prepare(`DELETE FROM refs WHERE ${stable}`).bind(version),
    e.DB.prepare(
      "INSERT OR IGNORE INTO refs SELECT s.node,a.id FROM scans s,json_each(s.links) l JOIN assets a ON a.id=l.value WHERE s.run=? AND a.status='active'",
    ).bind(run),
    e.DB.prepare(
      `UPDATE assets SET orphan=CASE WHEN ${unheld} THEN coalesce(orphan,?) ELSE NULL END WHERE status='active'`,
    ).bind(now()),
    e.DB.prepare("DELETE FROM scans WHERE run=?").bind(run),
  ]);
  await collect(e, version);
}
