import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { requireThat, transact } from "./database.ts";
import { matches } from "./recognition.ts";
import type { Member } from "./records.ts";

export async function people(members: Member[]) {
  const { pinyin } = await import("pinyin-pro");
  return members.map(({ id, realName, displayName, orgAdmin, bio, contacts, avatar }) => {
    const keys = [realName, displayName].flatMap((name) => {
      const syllables = pinyin(name, {
        type: "array",
        toneType: "none",
        surname: name === realName ? "head" : "off",
      });
      return [name, syllables.join(""), syllables.map((s) => s[0]).join("")];
    });
    return { id, realName, displayName, orgAdmin, bio, contacts, avatar, keys };
  });
}

export async function directory(
  env: Env,
  token: string,
  { member, query = "" }: { member?: string; query?: string } = {},
) {
  const members = await transact(env, async (tx) => {
    await actor(tx, token);
    if (member) {
      const person = await tx.get("member", member);
      return person?.active ? [person] : [];
    }
    return tx.list("member", "json_extract(data,'$.active')");
  });
  return (await people(members)).filter((member) => matches(member, query));
}
export async function editProfile(
  env: Env,
  token: string,
  input: Pick<Member, "displayName" | "bio" | "contacts" | "profileVersion">,
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(
      me.profileVersion === input.profileVersion,
      "个人资料已更新，请先复制改动，再刷新页面。",
      409,
    );
    const profile = {
      ...me,
      profileVersion: me.profileVersion + 1,
      displayName: input.displayName.trim(),
      bio: input.bio.trim(),
      contacts: input.contacts.trim(),
    };
    tx.put("member", profile);
    return profile;
  });
}

export async function roster(env: Env, token: string) {
  return transact(env, async (tx) => {
    requireThat((await actor(tx, token)).orgAdmin);
    const members = await tx.list("member");
    return members.map(({ id, displayName, realName, orgAdmin, active }) => ({
      id,
      displayName,
      realName,
      orgAdmin,
      active,
    }));
  });
}
