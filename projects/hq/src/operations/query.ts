import type { Env } from "../../cloudflare.config.ts";
export type Query = (sql: string, params: string[]) => Promise<Record<string, unknown>[]>;
export type Readable = Pick<Env, "DB"> | Query;

export async function query<T>(source: Readable, sql: string, params: string[]) {
  if (typeof source === "function") return (await source(sql, params)) as T[];
  return (
    await source.DB.prepare(sql)
      .bind(...params)
      .all<T>()
  ).results;
}
