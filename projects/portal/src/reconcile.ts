import { assets } from "./codec.ts";
import { type Bindings, id, now } from "./core.ts";
import { recoverDrive, stable, transition, unheld } from "./drive-recovery.ts";
import { installation } from "./github.ts";
import { releaseChanges, retrySubmissions } from "./submissions.ts";
import { type Kind, scanThreads } from "./upstream.ts";

async function scan(e: Bindings, token: string, run: string, kind: Kind) {
  const insert = e.DB.prepare("INSERT INTO scans VALUES(?,?,?,?,?,?,?)");
  const records: D1PreparedStatement[] = [];
  for await (const item of scanThreads(e, token, kind)) {
    for (const post of item.posts) {
      records.push(
        insert.bind(
          run,
          post.id,
          item.id,
          kind,
          item.number,
          JSON.stringify(assets(post.body, e.ORIGIN)),
          now(),
        ),
      );
      if (records.length === 250) await e.DB.batch(records.splice(0));
    }
  }
  if (records.length) await e.DB.batch(records);
}
async function collect(e: Bindings, version: number) {
  const cutoff = now() - Number(e.GRACE);
  const filesToTrash = await e.DB.prepare(
    `SELECT id,drive FROM assets WHERE status='active' AND orphan<? AND ${unheld} AND ${stable} LIMIT 50`,
  )
    .bind(cutoff, version)
    .all<{ id: string; drive: string }>();
  for (const asset of filesToTrash.results) {
    await transition(
      e,
      { ...asset, folder_id: null, status: "active" },
      { status: "trashing", cutoff, version },
    );
  }
}
export async function scheduled(_controller: unknown, e: Bindings) {
  const repairs = await Promise.allSettled([recoverDrive(e), retrySubmissions(e)]);
  const failures = repairs.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  try {
    await maintain(e);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length) throw new AggregateError(failures, "Incomplete Portal reconciliation");
}
async function maintain(e: Bindings) {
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
      ]),
  );
  const cutoff = now() - 3600;
  await scan(e, token, run, "issues");
  await scan(e, token, run, "discussions");
  await e.DB.batch([
    e.DB.prepare(
      "INSERT OR IGNORE INTO sidecars(node,root,kind,number) SELECT node,root,kind,number FROM scans WHERE run=?",
    ).bind(run),
    ...releaseChanges(e, cutoff),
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
