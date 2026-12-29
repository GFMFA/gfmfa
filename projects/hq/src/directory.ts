import type { Env } from "../cloudflare.config.ts";
import {
  actorStmt,
  parseRows,
  readBatch,
  requireActor,
  requireThat,
  tagRevision,
} from "./database.ts";
import { matches } from "./recognition.ts";
import type { Member } from "./records.ts";
import { memberTx } from "./scope.ts";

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
  const { results, revision } = await readBatch(env, (db, now) => [
    actorStmt(db, token, now),
    member
      ? db
          .prepare("SELECT data FROM current WHERE kind='member' AND id=? AND active=1")
          .bind(member)
      : db.prepare("SELECT data FROM current WHERE kind='member' AND active=1"),
  ]);
  requireActor(results[0] as D1Result<{ data: string }>);
  const members = parseRows<Member>(results[1] as D1Result<{ data: string }>);
  return tagRevision(
    (await people(members)).filter((m) => matches(m, query)),
    revision,
  );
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
    const displayName = input.displayName.trim();
    const { nameKeys } = await import("./pinyin.ts");
    const profile = {
      ...me,
      profileVersion: me.profileVersion + 1,
      displayName,
      bio: input.bio.trim(),
      contacts: input.contacts.trim(),
      keys: nameKeys(me.realName, displayName),
    };
    tx.put("member", profile);
    return profile;
  });
}

export async function roster(env: Env, token: string) {
  const { results } = await readBatch(env, (db, now) => [
    actorStmt(db, token, now),
    db.prepare("SELECT data FROM current WHERE kind='member'"),
  ]);
  requireThat(requireActor(results[0] as D1Result<{ data: string }>).orgAdmin);
  const members = parseRows<Member>(results[1] as D1Result<{ data: string }>);
  return members.map(({ id, displayName, realName, orgAdmin, active }) => ({
    id,
    displayName,
    realName,
    orgAdmin,
    active,
  }));
}
