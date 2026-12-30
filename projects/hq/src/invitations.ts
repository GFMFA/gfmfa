import type { Env } from "../cloudflare.config.ts";
import { type InvitationRow, invitationState, retryTime, toInvitation } from "./admission.ts";
import { readConsistent, requireActor, requireThat, transact } from "./database.ts";
import { adminTx } from "./scope.ts";
import { opaque } from "./secrets.ts";

const INVITE_COLS = `id, audit_id, issuer_id, operation_id, email, uses, hours, note, revoked,
  redeemed, created_at, expires_at, due_at, failures, version`;

export async function invite(
  env: Env,
  token: string,
  options: {
    operation?: string;
    note?: string;
    email?: string;
    uses?: number;
    hours?: number;
  } = {},
) {
  const email = options.email?.trim().toLowerCase() || undefined;
  const { uses = 1, hours = 24, operation = opaque() } = options;
  const note = options.note?.trim() ?? "";
  requireThat(
    Number.isInteger(uses) &&
      uses >= 1 &&
      uses <= 100 &&
      Number.isInteger(hours) &&
      hours >= 1 &&
      hours <= 24,
    "请设置 1 至 100 个名额和 1 至 24 小时有效期。",
    400,
  );
  const result = await adminTx(env, token, async (tx, me) => {
    const priorRow = await tx
      .sql(
        `SELECT ${INVITE_COLS} FROM invitations WHERE issuer_id = ? AND operation_id = ?`,
        me.id,
        operation,
      )
      .first<InvitationRow>();
    if (priorRow) {
      const prior = toInvitation(priorRow);
      requireThat(
        prior.note === note &&
          prior.email === email &&
          prior.hours === hours &&
          prior.uses === uses &&
          invitationState(prior, tx.now) === "valid",
        "这次邀请已签发，请刷新查看已有邀请。",
        409,
      );
      return { id: prior.id, link: `${env.ORIGIN}/join/${prior.id}` };
    }
    const id = opaque();
    const auditId = opaque();
    tx.audit(me.id, "invite", auditId);
    tx.writes.push(
      tx.sql(
        `INSERT INTO invitations(
          id, audit_id, issuer_id, operation_id, email, uses, hours, note,
          revoked, redeemed, created_at, expires_at, due_at, failures, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?, ?, ?, 0, 1)`,
        id,
        auditId,
        me.id,
        operation,
        email ?? null,
        uses,
        hours,
        note,
        tx.now,
        tx.now + hours * 3600000,
        email ? tx.now : null,
      ),
    );
    return { id, link: `${env.ORIGIN}/join/${id}` };
  });
  if (email) await deliverInvitation(env, result.id, Date.now());
  return result;
}

export async function revoke(env: Env, token: string, id: string) {
  return adminTx(env, token, async (tx, me) => {
    const row = await tx
      .sql(`SELECT ${INVITE_COLS} FROM invitations WHERE id = ?`, id)
      .first<InvitationRow>();
    requireThat(row);
    const invitation = toInvitation(row);
    if (invitation.revoked) return;
    tx.audit(me.id, "revoke", invitation.auditId);
    tx.writes.push(
      tx.sql(
        "UPDATE invitations SET revoked = 1, due_at = NULL, version = version + 1 WHERE id = ?",
        id,
      ),
    );
  });
}

export async function invitations(env: Env, token: string) {
  return readConsistent(env, async (r) => {
    const [actorRes, listRes] = await r.batch([
      r.actor(token),
      r.sql(`SELECT ${INVITE_COLS} FROM invitations ORDER BY created_at DESC`),
    ]);
    requireThat(requireActor(actorRes).orgAdmin);
    return (listRes.results as InvitationRow[]).map((raw) => {
      const row = toInvitation(raw);
      return { ...row, state: invitationState(row, r.now) };
    });
  });
}

export async function sendInvitations(env: Env, time: number) {
  const rows = await transact(env, async (tx) => {
    const { results } = await tx
      .sql(
        "SELECT id FROM invitations WHERE due_at IS NOT NULL AND due_at <= ? ORDER BY due_at LIMIT 20",
        time,
      )
      .all<{ id: string }>();
    return results;
  });
  for (const row of rows) await deliverInvitation(env, row.id, time);
}

async function deliverInvitation(env: Env, id: string, time: number) {
  const pending = await transact(env, async (tx) => {
    const row = await tx
      .sql(`SELECT ${INVITE_COLS} FROM invitations WHERE id = ?`, id)
      .first<InvitationRow>();
    if (!row) return;
    const item = toInvitation(row);
    if (item.due === null || item.due > time) return;
    if (invitationState(item, time) !== "valid" || !item.email) {
      tx.writes.push(tx.sql("UPDATE invitations SET due_at = NULL WHERE id = ?", id));
      return;
    }
    tx.guard("SELECT 1 FROM invitations WHERE id = ? AND due_at = ?", id, item.due);
    tx.writes.push(tx.sql("UPDATE invitations SET due_at = ? WHERE id = ?", time + 120_000, id));
    return { email: item.email, failures: item.failures };
  });
  if (!pending) return;
  const name = [env.ORG_SHORT_NAME, "HQ"].filter(Boolean).join(" ");
  let due: number | null = null;
  try {
    await env.EMAIL.send({
      to: pending.email,
      from: { email: env.FROM, name },
      subject: "受邀加入 HQ",
      text: `请用本邮箱验证并加入组织。\n${env.ORIGIN}/join/${id}`,
    });
  } catch (error) {
    due = retryTime(error, time, pending.failures);
  }
  await transact(env, async (tx) => {
    tx.writes.push(
      tx.sql(
        "UPDATE invitations SET due_at = ?, failures = ? WHERE id = ? AND due_at = ?",
        due,
        pending.failures + 1,
        id,
        time + 120_000,
      ),
    );
  });
}
