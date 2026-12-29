import type { Env } from "../cloudflare.config.ts";
import {
  ACTOR_SQL,
  type Change,
  parseRow,
  parseRows,
  requireActor,
  requireThat,
  transact,
} from "./database.ts";
import type { Member, Space } from "./records.ts";
import { opaque } from "./secrets.ts";

export function readAccess(actorRes: D1Result, spacesRes: D1Result, spaceId?: string) {
  const me = requireActor(actorRes);
  const allSpaces = parseRows<Space>(spacesRes);
  const visible = allSpaces.filter((s) => canRead(s, me));
  const space = spaceId ? allSpaces.find((s) => s.id === spaceId) : undefined;
  if (spaceId) requireThat(space && canRead(space, me));
  return { me, allSpaces, visible, visibleSpaces: visible.map((s) => s.id), space };
}

export function readSpace(actorRes: D1Result, spaceRes: D1Result) {
  const me = requireActor(actorRes);
  const space = parseRow<Space>(spaceRes);
  requireThat(space && canRead(space, me));
  return { me, space };
}

export async function readableSpaces(tx: Change, member: Member) {
  return (await tx.list("space")).filter((s) => canRead(s, member)).map((s) => s.id);
}

export async function actor(tx: Change, token: string): Promise<Member> {
  const row = await tx.sql(ACTOR_SQL, token, tx.now).first<{ data: string }>();
  const member: Member | undefined = row ? JSON.parse(row.data) : undefined;
  requireThat(member?.active, "请重新登录。", 401);
  return member;
}

// Parse-Don't-Validate transaction seams: validate session, role, Space access,
// and archival state once before entering domain mutations.
export function memberTx<T>(env: Env, token: string, plan: (tx: Change, me: Member) => Promise<T>) {
  return transact(env, async (tx) => plan(tx, await actor(tx, token)));
}

export function adminTx<T>(env: Env, token: string, plan: (tx: Change, me: Member) => Promise<T>) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(me.orgAdmin);
    return plan(tx, me);
  });
}

export function spaceTx<T>(
  env: Env,
  token: string,
  id: string,
  options: { manage?: boolean; write?: boolean },
  plan: (tx: Change, me: Member, space: Space) => Promise<T>,
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, id, !!options.manage);
    if (options.write) writable(space);
    return plan(tx, me, space);
  });
}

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
    WHERE kind='handle' AND space=?`,
      tx.revision + 1,
      id,
    ),
    tx.sql("DELETE FROM records WHERE space=?", id),
  );
}
