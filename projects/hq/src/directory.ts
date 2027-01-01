import type { Env } from "../cloudflare.config.ts";
import {
  MEMBER_COLS,
  type MemberRow,
  readConsistent,
  requireActor,
  requireThat,
  tagRead,
  toMember,
} from "./database.ts";
import { matches } from "./recognition.ts";
import type { Member } from "./records.ts";
import { memberTx } from "./scope.ts";
import { digest } from "./secrets.ts";
import { attribution, type bylinesOf } from "./view-index.ts";

const maxProfiles = 100;

// A delayed write can commit with a timestamp below the reader's progress.
// Use the index only to decide whether a full byline comparison is needed.
export const PROFILE_CHECK_SQL = `SELECT m.id, ${attribution}
  FROM members m ORDER BY m.id
  LIMIT CASE WHEN EXISTS (SELECT 1 FROM members WHERE updated_at > ?)
    THEN ${maxProfiles + 1} ELSE 0 END`;

export function profileDigest(env: Env, post: string, scope: string, profiles: D1Result) {
  if (!profiles.results.length || profiles.results.length > maxProfiles) return undefined;
  return digest(env.KEY, "post-profiles", post, scope, JSON.stringify(profiles.results));
}

// A name can change and change back between batches. A digest of the first
// batch is only reusable if it describes every byline the page actually sent.
export function matchesBylines(profiles: D1Result, bylines: ReturnType<typeof bylinesOf>) {
  const rows = profiles.results as {
    id: string;
    author: string;
    authorActive: number;
    authorAvatar: string | null;
  }[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return Object.entries(bylines).every(([id, byline]) => {
    const row = byId.get(id);
    return (
      row?.author === byline.name &&
      row.authorActive === Number(byline.active) &&
      row.authorAvatar === (byline.avatar ?? null)
    );
  });
}

export async function people(members: Member[]) {
  const needsPinyin = members.some((m) => !m.keys?.length);
  const nameKeys = needsPinyin ? (await import("./pinyin.ts")).nameKeys : undefined;
  return members.map(({ id, realName, displayName, orgAdmin, bio, contacts, avatar, keys }) => ({
    id,
    realName,
    displayName,
    orgAdmin,
    bio,
    contacts,
    avatar,
    keys: keys?.length ? keys : (nameKeys?.(realName, displayName) ?? []),
  }));
}

export async function directory(
  env: Env,
  token: string,
  { member, query = "" }: { member?: string; query?: string } = {},
) {
  return readConsistent(env, async (r) => {
    const [actorRes, membersRes] = await r.batch([
      r.actor(token),
      member
        ? r.sql(`SELECT ${MEMBER_COLS} FROM members WHERE id = ? AND active = 1`, member)
        : r.sql(`SELECT ${MEMBER_COLS} FROM members WHERE active = 1`),
    ]);
    const me = requireActor(actorRes);
    const members = (membersRes.results as MemberRow[]).map(toMember);
    const maxMark = Math.max(0, ...members.map((m) => m.updatedAt ?? 0));
    r.observe(me, [], undefined, maxMark);
    return tagRead(
      (await people(members)).filter((m) => matches(m, query)),
      r.revision,
      r.token,
    );
  });
}

export async function editProfile(
  env: Env,
  token: string,
  input: Pick<Member, "displayName" | "bio" | "contacts" | "profileVersion">,
) {
  return memberTx(env, token, async (tx, me) => {
    requireThat(
      me.profileVersion === input.profileVersion,
      "个人资料已更新，请先复制改动，再刷新页面。",
      409,
    );
    tx.guard(
      "SELECT 1 FROM members WHERE id = ? AND profile_version = ?",
      me.id,
      me.profileVersion,
    );
    const displayName = input.displayName.trim();
    const { nameKeys } = await import("./pinyin.ts");
    const keys = nameKeys(me.realName, displayName);
    const profile: Member = {
      ...me,
      profileVersion: me.profileVersion + 1,
      displayName,
      bio: input.bio.trim(),
      contacts: input.contacts.trim(),
      keys,
    };
    tx.writes.push(
      tx.sql(
        `UPDATE members
         SET display_name = ?, bio = ?, contacts = ?, profile_version = profile_version + 1,
             updated_at = ?, name_keys = ?
         WHERE id = ?`,
        profile.displayName,
        profile.bio,
        profile.contacts,
        tx.mark,
        JSON.stringify(keys),
        me.id,
      ),
    );
    return profile;
  });
}

export async function roster(env: Env, token: string) {
  return readConsistent(env, async (r) => {
    const [actorRes, membersRes] = await r.batch([
      r.actor(token),
      r.sql(`SELECT ${MEMBER_COLS} FROM members`),
    ]);
    requireThat(requireActor(actorRes).orgAdmin);
    return (membersRes.results as MemberRow[])
      .map(toMember)
      .map(({ id, displayName, realName, orgAdmin, active }) => ({
        id,
        displayName,
        realName,
        orgAdmin,
        active,
      }));
  });
}
