import type { Env } from "../cloudflare.config.ts";
import { parseRows, readConsistent, requireActor, requireThat, tagRevision } from "./database.ts";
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
  return readConsistent(env, async (r) => {
    const [actorRes, membersRes] = await r.batch([
      r.actor(token),
      member ? r.listStmt("member", "id=? AND active=1", member) : r.listStmt("member", "active=1"),
    ]);
    requireActor(actorRes);
    const members = parseRows<Member>(membersRes);
    return tagRevision(
      (await people(members)).filter((m) => matches(m, query)),
      r.revision,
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
  return readConsistent(env, async (r) => {
    const [actorRes, membersRes] = await r.batch([r.actor(token), r.listStmt("member")]);
    requireThat(requireActor(actorRes).orgAdmin);
    return parseRows<Member>(membersRes).map(({ id, displayName, realName, orgAdmin, active }) => ({
      id,
      displayName,
      realName,
      orgAdmin,
      active,
    }));
  });
}
