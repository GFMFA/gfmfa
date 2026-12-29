import { type Change, requireThat } from "./database.ts";
import type { Member, Space } from "./records.ts";
import { opaque } from "./secrets.ts";

export function newSpace(
  tx: Change,
  name: string,
  creator?: string,
  restricted = false,
  description = "",
): Space {
  return {
    id: creator ? opaque() : "commons",
    version: 1,
    name,
    description,
    commons: !creator,
    private: restricted,
    created: tx.now,
    managers: creator ? [creator] : [],
    joined: creator && restricted ? { [creator]: tx.revision + 1 } : {},
    follows: {},
  };
}

export function canRead(space: Space, member: Member) {
  return member.active && (!space.private || Object.hasOwn(space.joined, member.id));
}

export function steward(space: Space, member: Member) {
  return (
    canRead(space, member) &&
    (space.managers.includes(member.id) ||
      (member.orgAdmin && !space.private && (space.commons || !space.managers.length)))
  );
}

export function summary(space: Space, member: Member) {
  return {
    id: space.id,
    name: space.name,
    accessSince: space.joined[member.id] ?? member.activation,
    private: space.private,
    archived: space.archived,
    commons: space.commons,
    following: space.commons || space.private || !!space.follows[member.id],
    steward: steward(space, member),
  };
}

export async function access(tx: Change, me: Member, id: string, manage = false) {
  const space = await tx.get("space", id);
  requireThat(space && canRead(space, me) && (!manage || steward(space, me)));
  return space;
}
export function writable(space: Space) {
  requireThat(!space.archived, "空间已归档，取消归档后才能修改。", 409);
}

export function orphan(tx: Change, by: string, space: Space) {
  space.archived ??= tx.now;
  space.orphaned = tx.now;
  tx.audit(by, "orphan", space.id, space.id);
  tx.effects.push({ kind: "orphan", subject: space.id, at: tx.now });
}

export function scrubSpace(tx: Change, id: string) {
  tx.forget("space", id);
  tx.writes.push(
    tx.sql(
      `INSERT INTO records(kind,id,since,data)
    SELECT 'redacted',id,?,json_object('id',id,'state','REDACTED') FROM current
    WHERE kind='handle' AND json_extract(data,'$.space')=?`,
      tx.revision + 1,
      id,
    ),
    tx.sql("DELETE FROM records WHERE json_extract(data,'$.space')=?", id),
  );
}
