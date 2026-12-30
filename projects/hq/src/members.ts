import type { Env } from "../cloudflare.config.ts";
import { type InvitationRow, toInvitation } from "./admission.ts";
import { type Change, requireThat } from "./database.ts";
import type { Member } from "./records.ts";
import { adminTx, loadMember, loadSpaces, memberTx, orphan } from "./scope.ts";
import { opaque } from "./secrets.ts";

export async function revokeIssued(tx: Change, by: string, issuer: string) {
  tx.writes.push(tx.sql("DELETE FROM challenges WHERE issuer_id = ?", issuer));
  const { results } = await tx
    .sql(
      `SELECT id, audit_id, issuer_id, operation_id, email, uses, hours, note, revoked,
       redeemed, created_at, expires_at, due_at, failures, version
       FROM invitations WHERE issuer_id = ? AND revoked = 0`,
      issuer,
    )
    .all<InvitationRow>();
  for (const raw of results) {
    const row = toInvitation(raw);
    if (row.revoked || row.expires <= tx.now || row.redeemed.length >= row.uses) continue;
    tx.writes.push(
      tx.sql(
        "UPDATE invitations SET revoked = 1, due_at = NULL, version = version + 1 WHERE id = ?",
        row.id,
      ),
    );
    tx.audit(by, "auto-revoke", row.auditId);
  }
  tx.postGuard("SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM challenges WHERE issuer_id = ?)", issuer);
  tx.postGuard(
    `SELECT 1 WHERE NOT EXISTS (
       SELECT 1 FROM invitations
       WHERE issuer_id = ? AND revoked = 0 AND expires_at > ? AND json_array_length(redeemed) < uses
     )`,
    issuer,
    tx.now,
  );
}

async function keepOrgAdmin(tx: Change, id: string) {
  const other = await tx
    .sql("SELECT 1 FROM members WHERE id != ? AND active = 1 AND org_admin = 1 LIMIT 1", id)
    .first();
  requireThat(other, "请先将另一位成员设为组织管理员。", 409);
  tx.postGuard("SELECT 1 FROM members WHERE active = 1 AND org_admin = 1");
}

export async function setOrgAdmin(
  env: Env,
  token: string,
  { id, orgAdmin }: { id: string; orgAdmin: boolean },
) {
  return adminTx(env, token, async (tx, me) => {
    const member = await loadMember(tx, id);
    requireThat(member?.active);
    if (member.orgAdmin === orgAdmin) return;
    tx.guard(
      "SELECT 1 FROM members WHERE id = ? AND active = 1 AND auth_version = ?",
      id,
      member.authVersion ?? 1,
    );
    if (!orgAdmin) {
      await keepOrgAdmin(tx, id);
      await revokeIssued(tx, me.id, id);
    }
    tx.writes.push(
      tx.sql(
        "UPDATE members SET org_admin = ?, auth_version = auth_version + 1, updated_at = ? WHERE id = ?",
        Number(orgAdmin),
        tx.mark,
        id,
      ),
    );
    tx.audit(me.id, orgAdmin ? "promote" : "demote", id);
  });
}

export function endSessions(tx: Change, id: string) {
  tx.writes.push(tx.sql("DELETE FROM sessions WHERE member_id = ?", id));
}

export async function signOut(env: Env, token: string, { all }: { all: boolean }) {
  return memberTx(env, token, async (tx, me) => {
    if (all) endSessions(tx, me.id);
    else tx.writes.push(tx.sql("DELETE FROM sessions WHERE id = ?", token));
  });
}

export async function forceSignOut(env: Env, token: string, { id }: { id: string }) {
  return adminTx(env, token, async (tx, me) => {
    requireThat((await loadMember(tx, id))?.active);
    endSessions(tx, id);
    tx.audit(me.id, "force-sign-out", id);
  });
}

export async function correctName(
  env: Env,
  token: string,
  { id, realName }: { id: string; realName: string },
) {
  return adminTx(env, token, async (tx, me) => {
    const member = await loadMember(tx, id);
    requireThat(member);
    const cleanReal = realName.trim();
    requireThat(cleanReal, "请填写真实姓名。", 400);
    if (member.realName === cleanReal) return;
    const { nameKeys } = await import("./pinyin.ts");
    tx.writes.push(
      tx.sql(
        "UPDATE members SET real_name = ?, name_keys = ?, updated_at = ? WHERE id = ?",
        cleanReal,
        JSON.stringify(nameKeys(cleanReal, member.displayName)),
        tx.mark,
        id,
      ),
    );
    tx.audit(me.id, "correct-name", id);
    if (me.id !== id && member.active) {
      tx.writes.push(
        tx.sql(
          "INSERT INTO notices(id, recipient_id, kind, space_id, target_id, reason, mark, created_at) VALUES (?, ?, 'correct-name', NULL, NULL, NULL, ?, ?)",
          opaque(),
          id,
          tx.mark,
          tx.now,
        ),
      );
    }
  });
}

export async function resetSpaces(tx: Change, by: string, id: string) {
  for (const space of await loadSpaces(tx)) {
    const manager = space.managers.includes(id);
    if (!space.joined[id] && !space.follows[id] && !manager) continue;
    tx.guard(
      "SELECT 1 FROM spaces WHERE id = ? AND state_version = ?",
      space.id,
      space.stateVersion ?? 1,
    );
    let stateChanged = false;
    if (space.follows[id]) {
      tx.writes.push(
        tx.sql("DELETE FROM space_follows WHERE space_id = ? AND member_id = ?", space.id, id),
      );
      stateChanged = true;
    }
    if (manager) {
      space.managers = space.managers.filter((m) => m !== id);
      tx.writes.push(
        tx.sql("DELETE FROM space_managers WHERE space_id = ? AND member_id = ?", space.id, id),
      );
      tx.audit(by, "dismiss", id, space.id);
      stateChanged = true;
    }
    if (space.private && space.joined[id]) {
      delete space.joined[id];
      tx.writes.push(
        tx.sql("DELETE FROM space_members WHERE space_id = ? AND member_id = ?", space.id, id),
      );
      tx.audit(by, "remove", id, space.id);
      stateChanged = true;
      const [successor] = Object.keys(space.joined).sort(
        (a, b) => space.joined[a] - space.joined[b],
      );
      if (!successor) {
        orphan(tx, by, space);
        continue;
      }
      if (!space.managers.length && successor) {
        space.managers.push(successor);
        tx.writes.push(
          tx.sql(
            "INSERT INTO space_managers(space_id, member_id) VALUES (?, ?)",
            space.id,
            successor,
          ),
          tx.sql(
            "INSERT INTO notices(id, recipient_id, kind, space_id, target_id, reason, mark, created_at) VALUES (?, ?, 'succeed', ?, NULL, NULL, ?, ?)",
            opaque(),
            successor,
            space.id,
            tx.mark,
            tx.now,
          ),
        );
        tx.audit(by, "succession", successor, space.id);
      }
    }
    if (stateChanged) {
      tx.writes.push(
        tx.sql(
          "UPDATE spaces SET state_version = state_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
          tx.mark,
          space.id,
        ),
      );
    }
  }
  tx.postGuard(
    `SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM space_members WHERE member_id = ?)
     AND NOT EXISTS (SELECT 1 FROM space_managers WHERE member_id = ?)
     AND NOT EXISTS (SELECT 1 FROM space_follows WHERE member_id = ?)`,
    id,
    id,
    id,
  );
}

export function resetIdentity(
  tx: Change,
  member: Member,
  recovery?: Pick<Member, "email" | "activation">,
) {
  if (member.avatar) {
    tx.writes.push(tx.sql("DELETE FROM handles WHERE id = ?", member.avatar));
  }
  if (recovery) {
    tx.writes.push(
      tx.sql(
        `UPDATE members
         SET email = ?, activation_at = ?, avatar_handle_id = NULL, bio = '', contacts = '',
             auth_version = auth_version + 1, updated_at = ?
         WHERE id = ?`,
        recovery.email,
        recovery.activation,
        tx.mark,
        member.id,
      ),
    );
  } else {
    tx.writes.push(
      tx.sql(
        `UPDATE members
         SET active = 0, org_admin = 0, avatar_handle_id = NULL, bio = '', contacts = '',
             auth_version = auth_version + 1, updated_at = ?
         WHERE id = ?`,
        tx.mark,
        member.id,
      ),
    );
  }
}

export async function deactivate(env: Env, token: string, { id }: { id: string }) {
  return adminTx(env, token, (tx, me) => deactivateBy(tx, me, id));
}

export async function deactivateBy(tx: Change, me: { id: string; orgAdmin: boolean }, id: string) {
  requireThat(me.orgAdmin);
  const member = await loadMember(tx, id);
  requireThat(member?.active);
  tx.guard(
    "SELECT 1 FROM members WHERE id = ? AND active = 1 AND auth_version = ?",
    id,
    member.authVersion ?? 1,
  );
  if (member.orgAdmin) await keepOrgAdmin(tx, id);
  endSessions(tx, id);
  tx.writes.push(
    tx.sql(
      "DELETE FROM challenges WHERE id IN (?, ?, ?) OR for_member_id = ?",
      member.email,
      `原邮箱:${id}`,
      `新邮箱:${id}`,
      id,
    ),
    tx.sql("DELETE FROM identity_proofs WHERE email = ?", member.email),
  );
  await revokeIssued(tx, me.id, id);
  resetIdentity(tx, member);
  await resetSpaces(tx, me.id, id);
  tx.audit(me.id, "deactivate", id);
  if (member.orgAdmin) tx.audit(me.id, "demote", id);
}

export async function reactivate(env: Env, token: string, { id }: { id: string }) {
  return adminTx(env, token, async (tx, me) => {
    const member = await loadMember(tx, id);
    requireThat(member && !member.active);
    tx.guard(
      "SELECT 1 FROM members WHERE id = ? AND active = 0 AND auth_version = ?",
      id,
      member.authVersion ?? 1,
    );
    tx.writes.push(
      tx.sql("DELETE FROM challenges WHERE id = ?", `重新启用:${id}`),
      tx.sql(
        "UPDATE members SET active = 1, activation_at = ?, auth_version = auth_version + 1, updated_at = ? WHERE id = ?",
        tx.mark,
        tx.mark,
        id,
      ),
    );
    tx.audit(me.id, "reactivate", id);
  });
}
