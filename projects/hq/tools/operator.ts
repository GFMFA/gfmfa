import { z } from "zod";
import { audit } from "../src/operations/audit.ts";
import { snapshots } from "../src/operations/backup.ts";
import type { Query } from "../src/operations/query.ts";

export type { Query };

export async function request(query: Query, input: object, mode: string) {
  const id = crypto.randomUUID();
  const rows = await query(
    `INSERT INTO operations(id,epoch,mode,issued,input)
  SELECT ?,epoch,?,unixepoch(),? FROM gate WHERE id=1
  AND NOT EXISTS(SELECT 1 FROM operations WHERE state IN ('queued','running')) RETURNING id`,
    [id, mode, JSON.stringify(input)],
  );
  if (rows[0]?.id !== id)
    throw new Error("An operation is already in progress. Wait for its receipt.");
  return id;
}

export async function result(query: Query, id: string) {
  const [row] = await query("SELECT state,output FROM operations WHERE id=?", [id]);
  if (!row) throw new Error("Missing operation receipt. Inspect the target installation.");
  return { state: row.state, output: JSON.parse(String(row.output ?? "{}")) };
}
export async function suspend(query: Query, subject: string) {
  if (subject !== "transfer" && subject !== "restore" && !z.uuid().safeParse(subject).success) {
    throw new Error("Specify transfer, restore or the affected Member identifier.");
  }
  const rows = await query(
    "UPDATE gate SET closed=1,incident=?,epoch=epoch+1,proof=NULL WHERE id=1 AND closed=0 RETURNING epoch",
    [subject],
  );
  if (!rows.length) throw new Error("Already paused. Inspect the pending incident.");
  return rows[0];
}
export async function consoleAction(
  query: Query,
  input: Record<string, unknown>,
  mode: string,
): Promise<Record<string, unknown>> {
  switch (input.action) {
    case "pause":
      return suspend(query, String(input.subject));
    case "status": {
      const [row] = await query(
        `SELECT closed,incident,installation,epoch,proof IS NOT NULL AND (restoreUntil IS NULL OR restoreUntil>?) AS checked,
     (SELECT max(seq) FROM revisions) AS revision FROM gate WHERE id=1`,
        [String(Date.now())],
      );
      if (!row) throw new Error("Missing control record. Check migrations.");
      return {
        installation: row.installation,
        paused: Boolean(row.closed),
        incident: row.incident,
        revision: row.revision,
        canReopen: Boolean(row.checked),
      };
    }
    case "audit": {
      const after = z.int().nonnegative().safeParse(input.after);
      if (!after.success) throw new Error("Specify the exclusive starting revision.");
      return { records: await audit(query, after.data) };
    }
    case "catalog":
      return { sources: await snapshots(query) };
    case "result":
      return result(query, String(input.id));
    default:
      return { id: await request(query, input, mode) };
  }
}
