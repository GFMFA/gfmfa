export type Order = "oldest" | "newest" | "grouped";
export interface Link {
  id: string;
  seq: number;
  replyTo?: string;
  unavailable?: boolean;
}
export type Position = Link & { group: number };
export function discussion(rows: Link[], order: Order): Position[] {
  const groups = new Map<number, Position[]>();
  const root = new Map<string, number>();
  for (const row of rows) {
    if (row.seq === 1) continue;
    const group = order === "grouped" && row.replyTo ? (root.get(row.replyTo) ?? row.seq) : row.seq;
    root.set(row.id, group);
    if (row.unavailable && group !== row.seq) continue;
    const entries = groups.get(group) ?? [];
    entries.push({ ...row, group });
    groups.set(group, entries);
  }
  const live = Array.from(groups.values())
    .filter((group) => group.length > 1 || !group[0].unavailable)
    .flat();
  return order === "newest" ? live.reverse() : live;
}
