import type { Env } from "../cloudflare.config.ts";
import {
  ACTOR_SQL,
  type BatchReader,
  type Change,
  MEMBER_COLS,
  type MemberRow,
  type ReadSession,
  requireActor,
  requireThat,
  toMember,
  transact,
} from "./database.ts";
import type { Member, Space } from "./records.ts";
import { opaque } from "./secrets.ts";

export interface SpaceRow {
  id: string;
  name: string;
  description: string;
  is_commons: number;
  is_private: number;
  archived_at: number | null;
  orphaned_at: number | null;
  quiet_through: number;
  created_at: number;
  version: number;
  state_version: number;
  content_version: number;
  drive_version: number;
  updated_at: number;
}

export const SPACES_SQL = `SELECT id, name, description, is_commons, is_private, archived_at,
  orphaned_at, quiet_through, created_at, version, state_version, content_version, drive_version, updated_at
FROM spaces`;
export const SPACE_MANAGERS_SQL = "SELECT space_id, member_id FROM space_managers";
export const SPACE_MEMBERS_SQL = "SELECT space_id, member_id, joined_at FROM space_members";
export const SPACE_FOLLOWS_SQL = "SELECT space_id, member_id, followed_at FROM space_follows";

export function spaceListStmts(r: BatchReader, sessionToken?: string) {
  if (sessionToken) {
    const memberSub = "(SELECT member_id FROM sessions WHERE id = ?)";
    return [
      r.sql(SPACES_SQL),
      r.sql(SPACE_MANAGERS_SQL),
      r.sql(`${SPACE_MEMBERS_SQL} WHERE member_id = ${memberSub}`, sessionToken),
      r.sql(`${SPACE_FOLLOWS_SQL} WHERE member_id = ${memberSub}`, sessionToken),
    ] as const;
  }
  return [
    r.sql(SPACES_SQL),
    r.sql(SPACE_MANAGERS_SQL),
    r.sql(SPACE_MEMBERS_SQL),
    r.sql(SPACE_FOLLOWS_SQL),
  ] as const;
}

export function singleSpaceStmts(r: BatchReader, id: string) {
  return [
    r.sql(`${SPACES_SQL} WHERE id = ?`, id),
    r.sql(`${SPACE_MANAGERS_SQL} WHERE space_id = ?`, id),
    r.sql(`${SPACE_MEMBERS_SQL} WHERE space_id = ?`, id),
    r.sql(`${SPACE_FOLLOWS_SQL} WHERE space_id = ?`, id),
  ] as const;
}

type Rows = Pick<D1Result, "results">;

export function hydrateSpaces(
  spacesRes: Rows,
  managersRes: Rows,
  membersRes: Rows,
  followsRes: Rows,
): Space[] {
  const managersBySpace = new Map<string, string[]>();
  for (const row of managersRes.results as { space_id: string; member_id: string }[]) {
    const list = managersBySpace.get(row.space_id) ?? [];
    list.push(row.member_id);
    managersBySpace.set(row.space_id, list);
  }
  const joinedBySpace = new Map<string, Record<string, number>>();
  for (const row of membersRes.results as {
    space_id: string;
    member_id: string;
    joined_at: number;
  }[]) {
    const map = joinedBySpace.get(row.space_id) ?? {};
    map[row.member_id] = row.joined_at;
    joinedBySpace.set(row.space_id, map);
  }
  const followsBySpace = new Map<string, Record<string, number>>();
  for (const row of followsRes.results as {
    space_id: string;
    member_id: string;
    followed_at: number;
  }[]) {
    const map = followsBySpace.get(row.space_id) ?? {};
    map[row.member_id] = row.followed_at;
    followsBySpace.set(row.space_id, map);
  }
  return (spacesRes.results as SpaceRow[]).map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    commons: Boolean(row.is_commons),
    private: Boolean(row.is_private),
    archived: row.archived_at ?? undefined,
    orphaned: row.orphaned_at ?? undefined,
    quietThrough: row.quiet_through || undefined,
    created: row.created_at,
    version: row.version,
    stateVersion: row.state_version,
    contentVersion: row.content_version,
    driveVersion: row.drive_version,
    updatedAt: row.updated_at,
    managers: managersBySpace.get(row.id) ?? [],
    joined: joinedBySpace.get(row.id) ?? {},
    follows: followsBySpace.get(row.id) ?? {},
  }));
}

export function readAccess(
  r: ReadSession,
  actorRes: D1Result,
  spaceResults: [D1Result, D1Result, D1Result, D1Result],
  spaceId?: string,
) {
  const me = requireActor(actorRes);
  const allSpaces = hydrateSpaces(...spaceResults);
  const visible = allSpaces.filter((s) => canRead(s, me));
  const space = spaceId ? allSpaces.find((s) => s.id === spaceId) : undefined;
  if (spaceId) requireThat(space && canRead(space, me));
  r.observe(me, visible, space);
  return { me, allSpaces, visible, visibleSpaces: visible.map((s) => s.id), space };
}

export function readSpace(
  r: ReadSession,
  actorRes: D1Result,
  spaceResults: [Rows, Rows, Rows, Rows],
) {
  const me = requireActor(actorRes);
  const [space] = hydrateSpaces(...spaceResults);
  requireThat(space && canRead(space, me));
  r.observe(me, [space], space);
  return { me, space };
}

export async function readDriveBatch(
  r: ReadSession,
  token: string,
  id: string,
  statements: D1PreparedStatement[],
) {
  const [actor, space, membership, ...results] = await r.batch([
    r.actor(token),
    r.sql(`${SPACES_SQL} WHERE id = ?`, id),
    r.sql(
      `${SPACE_MEMBERS_SQL}
       WHERE space_id = ? AND member_id = (SELECT member_id FROM sessions WHERE id = ?)`,
      id,
      token,
    ),
    ...statements,
  ]);
  // Managers and follows never grant read access. Keep this partial Space out of stewardship checks.
  const empty = { results: [] };
  readSpace(r, actor, [space, empty, membership, empty]);
  return results;
}

export async function loadSpace(tx: Change, id: string): Promise<Space | undefined> {
  const res = await tx.batch([...singleSpaceStmts(tx, id)]);
  const space = hydrateSpaces(res[0], res[1], res[2], res[3])[0];
  if (space) tx.advance(space.updatedAt);
  return space;
}

export async function loadSpaces(tx: Change): Promise<Space[]> {
  const res = await tx.batch([...spaceListStmts(tx)]);
  const spaces = hydrateSpaces(res[0], res[1], res[2], res[3]);
  tx.advance(...spaces.map((s) => s.updatedAt));
  return spaces;
}

export async function loadMember(tx: Change, id: string): Promise<Member | undefined> {
  const row = await tx
    .sql(`SELECT ${MEMBER_COLS} FROM members WHERE id = ?`, id)
    .first<MemberRow>();
  if (!row) return undefined;
  const member = toMember(row);
  tx.advance(member.updatedAt, member.readUpdatedAt);
  return member;
}

export async function actor(tx: Change, token: string): Promise<Member> {
  const row = await tx.sql(ACTOR_SQL, token, tx.now).first<MemberRow>();
  requireThat(row && row.active === 1, "请重新登录。", 401);
  const member = toMember(row);
  tx.advance(member.updatedAt, member.readUpdatedAt);
  tx.guard(
    `SELECT 1 FROM sessions s
     JOIN members m ON m.id = s.member_id
     WHERE s.id = ? AND s.expires_at > ? AND m.id = ? AND m.active = 1 AND m.auth_version = ?`,
    token,
    tx.now,
    member.id,
    member.authVersion ?? 1,
  );
  return member;
}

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
    stateVersion: 1,
    contentVersion: 1,
    driveVersion: 1,
    updatedAt: tx.mark,
    name,
    description,
    commons: !creator,
    private: restricted,
    created: tx.now,
    managers: creator ? [creator] : [],
    joined: creator && restricted ? { [creator]: tx.mark } : {},
    follows: {},
  };
}

export function insertSpace(tx: Change, space: Space) {
  tx.writes.push(
    tx.sql(
      `INSERT INTO spaces(
         id, name, description, is_commons, is_private, archived_at, orphaned_at,
         quiet_through, created_at, version, state_version, content_version, drive_version, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      space.id,
      space.name,
      space.description,
      Number(space.commons),
      Number(space.private),
      space.archived ?? null,
      space.orphaned ?? null,
      space.quietThrough ?? 0,
      space.created,
      space.version,
      space.stateVersion ?? 1,
      space.contentVersion ?? 1,
      space.driveVersion ?? 1,
      space.updatedAt ?? tx.mark,
    ),
  );
  for (const memberId of space.managers) {
    tx.writes.push(
      tx.sql("INSERT INTO space_managers(space_id, member_id) VALUES (?, ?)", space.id, memberId),
    );
  }
  for (const [memberId, joinedAt] of Object.entries(space.joined)) {
    tx.writes.push(
      tx.sql(
        "INSERT INTO space_members(space_id, member_id, joined_at) VALUES (?, ?, ?)",
        space.id,
        memberId,
        joinedAt,
      ),
    );
  }
  for (const [memberId, followedAt] of Object.entries(space.follows)) {
    tx.writes.push(
      tx.sql(
        "INSERT INTO space_follows(space_id, member_id, followed_at) VALUES (?, ?, ?)",
        space.id,
        memberId,
        followedAt,
      ),
    );
  }
}

export function touchSpaceContent(tx: Change, spaceId: string) {
  tx.writes.push(
    tx.sql(
      "UPDATE spaces SET content_version = content_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
      tx.mark,
      spaceId,
    ),
  );
}

export function guardSpaceDrive(tx: Change, space: Space) {
  tx.guard(
    "SELECT 1 FROM spaces WHERE id = ? AND drive_version = ?",
    space.id,
    space.driveVersion ?? 1,
  );
}

export function touchSpaceDrive(tx: Change, spaceId: string) {
  tx.writes.push(
    tx.sql(
      "UPDATE spaces SET drive_version = drive_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
      tx.mark,
      spaceId,
    ),
  );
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
  const space = await loadSpace(tx, id);
  requireThat(space && canRead(space, me) && (!manage || steward(space, me)));
  tx.guard(
    "SELECT 1 FROM spaces WHERE id = ? AND state_version = ?",
    space.id,
    space.stateVersion ?? 1,
  );
  return space;
}

export function writable(space: Space) {
  requireThat(!space.archived, "空间已归档，取消归档后才能修改。", 409);
}

export function orphan(tx: Change, by: string, space: Space) {
  space.archived ??= tx.now;
  space.orphaned = tx.now;
  tx.writes.push(
    tx.sql(
      "UPDATE spaces SET archived_at = coalesce(archived_at, ?), orphaned_at = ?, state_version = state_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
      tx.now,
      tx.now,
      tx.mark,
      space.id,
    ),
  );
  tx.audit(by, "orphan", space.id, space.id);
}

export function scrubSpace(tx: Change, id: string) {
  tx.writes.push(tx.sql("DELETE FROM spaces WHERE id = ?", id));
}
