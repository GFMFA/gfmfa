import type { Audit } from "../records.ts";
import { query, type Readable } from "./query.ts";

export async function audit(source: Readable, after = 0) {
  const rows = await query<{ data: string }>(
    source,
    `SELECT data FROM records WHERE until IS NULL AND kind='audit' AND since>?
 ORDER BY since,rowid`,
    [String(after)],
  );
  return rows.map((row) => JSON.parse(row.data) as Audit);
}
