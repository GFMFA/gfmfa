import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { type Change, requireThat, transact } from "./database.ts";
import type { Member } from "./records.ts";
import { orphan } from "./scope.ts";
import { opaque } from "./secrets.ts";

export async function revokeIssued(tx: Change, by: string, issuer: string) {
  tx.writes.push(
    tx.sql(
      "DELETE FROM records WHERE kind='challenge' AND json_extract(data,'$.issuer')=?",
      issuer,
    ),
  );
  const rows = await tx.list("invitation", "json_extract(data,'$.issuer')=?", issuer);
  for (const row of rows) {
    if (row.revoked || row.expires <= tx.now || row.redeemed.length >= row.uses) continue;
    tx.put("invitation", { ...row, revoked: true, due: null });
    tx.audit(by, "auto-revoke", row.auditId);
  }
}

async function keepOrgAdmin(tx: Change, id: string) {
  const others = await tx.list(
    "member",
    "id!=? AND json_extract(data,'$.active') AND json_extract(data,'$.orgAdmin')",
    id,
  );
  requireThat(others.length, "请先将另一位成员设为组织管理员。", 409);
}

export async function setOrgAdmin(
  env: Env,
  token: string,
  { id, orgAdmin }: { id: string; orgAdmin: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(me.orgAdmin);
    const member = await tx.get("member", id);
    requireThat(member?.active);
    if (member.orgAdmin === orgAdmin) return;
    if (!orgAdmin) {
      await keepOrgAdmin(tx, id);
      await revokeIssued(tx, me.id, id);
    }
    tx.put("member", { ...member, orgAdmin });
    tx.effects.push({ kind: "orgAdmin", subject: id, orgAdmin });
    tx.audit(me.id, orgAdmin ? "promote" : "demote", id);
  });
}

export function endSessions(tx: Change, id: string) {
  tx.writes.push(
    tx.sql("DELETE FROM records WHERE kind='session' AND json_extract(data,'$.member')=?", id),
  );
}

export async function signOut(env: Env, token: string, { all }: { all: boolean }) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    if (all) endSessions(tx, me.id);
    else tx.forget("session", token);
  });
}

export async function forceSignOut(env: Env, token: string, { id }: { id: string }) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(me.orgAdmin && (await tx.get("member", id))?.active);
    endSessions(tx, id);
    tx.audit(me.id, "force-sign-out", id);
  });
}

export async function correctName(
  env: Env,
  token: string,
  { id, realName }: { id: string; realName: string },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(me.orgAdmin);
    const member = await tx.get("member", id);
    requireThat(member);
    requireThat(realName.trim(), "请填写真实姓名。", 400);
    if (member.realName === realName.trim()) return;
    tx.put("member", { ...member, realName: realName.trim() });
    tx.audit(me.id, "correct-name", id);
    if (me.id !== id && member.active) {
      tx.put("notice", {
        id: opaque(),
        recipient: id,
        kind: "correct-name",
        revision: tx.revision + 1,
        at: tx.now,
      });
    }
  });
}

export async function resetSpaces(tx: Change, by: string, id: string) {
  for (const space of await tx.list("space")) {
    const manager = space.managers.includes(id);
    if (!space.joined[id] && !space.follows[id] && !manager) continue;
    delete space.follows[id];
    if (manager) {
      space.managers = space.managers.filter((m) => m !== id);
      tx.audit(by, "dismiss", id, space.id);
    }
    if (space.private) {
      delete space.joined[id];
      tx.audit(by, "remove", id, space.id);
      const [successor] = Object.keys(space.joined).sort(
        (a, b) => space.joined[a] - space.joined[b],
      );
      if (!successor) orphan(tx, by, space);
      if (!space.managers.length && successor) {
        space.managers.push(successor);
        tx.put("notice", {
          id: opaque(),
          recipient: successor,
          kind: "succeed",
          space: space.id,
          revision: tx.revision + 1,
          at: tx.now,
        });
        tx.audit(by, "succession", successor, space.id);
        tx.effects.push({ kind: "manager", space: space.id, subject: successor, appoint: true });
      }
    }
    tx.put("space", space);
  }
}

// Both live revocation and replay erase the same personal details. Only
// recovery of the sole Org Admin keeps that role through the reset.
export function resetIdentity(
  tx: Change,
  member: Member,
  recovery?: Pick<Member, "email" | "activation">,
) {
  if (member.avatar) tx.forget("handle", member.avatar);
  tx.forget("member", member.id);
  tx.put("member", {
    ...member,
    avatar: undefined,
    bio: "",
    contacts: "",
    ...(recovery ?? { active: false, orgAdmin: false }),
  });
}

export async function deactivate(env: Env, token: string, { id }: { id: string }) {
  return transact(env, async (tx) => deactivateBy(tx, await actor(tx, token), id));
}

export async function deactivateBy(tx: Change, me: { id: string; orgAdmin: boolean }, id: string) {
  requireThat(me.orgAdmin);
  const member = await tx.get("member", id);
  requireThat(member?.active);
  if (member.orgAdmin) await keepOrgAdmin(tx, id);
  endSessions(tx, id);
  tx.forget("challenge", member.email);
  tx.forget("challenge", `原邮箱:${id}`);
  tx.forget("challenge", `新邮箱:${id}`);
  tx.writes.push(
    tx.sql(
      "DELETE FROM records WHERE kind='proof' AND json_extract(data,'$.email')=?",
      member.email,
    ),
  );
  await revokeIssued(tx, me.id, id);
  resetIdentity(tx, member);
  tx.effects.push({ kind: "deactivate", subject: id });
  await resetSpaces(tx, me.id, id);
  tx.audit(me.id, "deactivate", id);
  if (member.orgAdmin) tx.audit(me.id, "demote", id);
}

export async function reactivate(env: Env, token: string, { id }: { id: string }) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(me.orgAdmin);
    const member = await tx.get("member", id);
    requireThat(member && !member.active);
    tx.forget("challenge", `重新启用:${id}`);
    tx.put("member", { ...member, active: true, activation: tx.revision + 1 });
    tx.audit(me.id, "reactivate", id);
  });
}
