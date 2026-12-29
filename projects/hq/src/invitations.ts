import type { Env } from "../cloudflare.config.ts";
import { actor, retryTime } from "./admission.ts";
import { requireThat, transact } from "./database.ts";
import { opaque } from "./secrets.ts";

export async function invite(
  env: Env,
  token: string,
  options: { note?: string; email?: string; uses?: number; hours?: number } = {},
) {
  const email = options.email?.trim().toLowerCase() || undefined;
  const { uses = 1, hours = 24 } = options;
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
  const result = await transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(me.admin);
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
      note: options.note?.trim() ?? "",
      expires: tx.now + hours * 3600000,
      redeemed: [],
    });
    return { id, link: `${env.ORIGIN}/join/${id}` };
  });
  if (email) await deliverInvitation(env, result.id, Date.now());
  return result;
}

export async function revoke(env: Env, token: string, id: string) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    requireThat(me.admin);
    const invitation = await tx.get("invitation", id);
    requireThat(invitation);
    if (invitation.revoked) return;
    tx.audit(me.id, "revoke", invitation.auditId);
    tx.put("invitation", { ...invitation, revoked: true, due: null });
  });
}

export async function invitations(env: Env, token: string) {
  return transact(env, async (tx) => {
    requireThat((await actor(tx, token)).admin);
    const rows = await tx.list("invitation", "1 ORDER BY since DESC");
    return rows.map((row) => ({
      ...row,
      state: row.revoked
        ? "revoked"
        : row.redeemed.length >= row.uses
          ? "exhausted"
          : row.expires <= tx.now
            ? "expired"
            : "valid",
    }));
  });
}

export async function sendInvitations(env: Env, time: number) {
  const rows = await transact(env, (tx) =>
    tx.list("invitation", "json_extract(data,'$.due')<=? LIMIT 20", time),
  );
  for (const row of rows) await deliverInvitation(env, row.id, time);
}

async function deliverInvitation(env: Env, id: string, time: number) {
  const pending = await transact(env, async (tx) => {
    const item = await tx.get("invitation", id);
    if (!item || item.due === null || item.due > time) return;
    if (item.revoked || item.redeemed.length >= item.uses || item.expires <= time || !item.email) {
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
