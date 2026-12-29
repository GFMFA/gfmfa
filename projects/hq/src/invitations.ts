import type { Env } from "../cloudflare.config.ts";
import { invitationState, retryTime } from "./admission.ts";
import {
  actorStmt,
  parseRows,
  readBatch,
  requireActor,
  requireThat,
  transact,
} from "./database.ts";
import type { Invitation } from "./records.ts";
import { adminTx } from "./scope.ts";
import { opaque } from "./secrets.ts";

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
    const [prior] = await tx.list(
      "invitation",
      "json_extract(data,'$.issuer')=? AND json_extract(data,'$.operation')=?",
      me.id,
      operation,
    );
    if (prior) {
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
    tx.put("invitation", {
      id,
      auditId,
      email,
      uses,
      issuer: me.id,
      failures: 0,
      due: email ? tx.now : null,
      note,
      operation,
      hours,
      expires: tx.now + hours * 3600000,
      redeemed: [],
    });
    return { id, link: `${env.ORIGIN}/join/${id}` };
  });
  if (email) await deliverInvitation(env, result.id, Date.now());
  return result;
}

export async function revoke(env: Env, token: string, id: string) {
  return adminTx(env, token, async (tx, me) => {
    const invitation = await tx.get("invitation", id);
    requireThat(invitation);
    if (invitation.revoked) return;
    tx.audit(me.id, "revoke", invitation.auditId);
    tx.put("invitation", { ...invitation, revoked: true, due: null });
  });
}

export async function invitations(env: Env, token: string) {
  const { now, results } = await readBatch(env, (db, t) => [
    actorStmt(db, token, t),
    db.prepare("SELECT data FROM current WHERE kind='invitation' ORDER BY since DESC"),
  ]);
  requireThat(requireActor(results[0] as D1Result<{ data: string }>).orgAdmin);
  const rows = parseRows<Invitation>(results[1] as D1Result<{ data: string }>);
  return rows.map((row) => ({
    ...row,
    state: invitationState(row, now),
  }));
}

export async function sendInvitations(env: Env, time: number) {
  const rows = await transact(env, (tx) => tx.list("invitation", "due<=? LIMIT 20", time));
  for (const row of rows) await deliverInvitation(env, row.id, time);
}

async function deliverInvitation(env: Env, id: string, time: number) {
  const pending = await transact(env, async (tx) => {
    const item = await tx.get("invitation", id);
    if (!item || item.due === null || item.due > time) return;
    if (invitationState(item, time) !== "valid" || !item.email) {
      tx.put("invitation", { ...item, due: null });
      return;
    }
    tx.put("invitation", { ...item, due: time + 120_000 });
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
    const item = await tx.get("invitation", id);
    if (item?.due === time + 120_000)
      tx.put("invitation", { ...item, due, failures: item.failures + 1 });
  });
}
