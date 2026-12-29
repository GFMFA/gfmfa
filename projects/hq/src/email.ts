import type { Env } from "../cloudflare.config.ts";
import { actor, deliver, pinFor } from "./admission.ts";
import { type Change, requireThat, transact } from "./database.ts";
import type { Records } from "./records.ts";
import { opaque, same } from "./secrets.ts";

async function available(tx: Change, email: string) {
  const existing = await tx.list("member", "json_extract(data,'$.email')=?", email);
  requireThat(!existing.length, "此邮箱不可用，请换一个邮箱。", 409);
}

function challenge(
  tx: Change,
  member: string,
  target: string,
  purpose: "原邮箱" | "新邮箱" | "重新启用",
): Records["challenge"] {
  return {
    id: `${purpose}:${member}`,
    forMember: member,
    target,
    purpose,
    nonce: opaque(),
    sent: tx.now,
    due: tx.now,
    failures: 0,
    attempts: 5,
    expires: tx.now + 600_000,
  };
}

export async function startChange(env: Env, token: string, { email }: { email: string }) {
  const jobs = await transact(env, async (tx) => {
    const me = await actor(tx, token);
    await available(tx, email);
    const old = challenge(tx, me.id, me.email, "原邮箱");
    const next = challenge(tx, me.id, email, "新邮箱");
    const previous = await tx.get("challenge", old.id);
    requireThat(!previous || tx.now - previous.sent >= 60_000, "请稍后再获取验证码。", 429);
    const first = await pinFor(env, old.id, old.nonce);
    while (first === (await pinFor(env, next.id, next.nonce))) next.nonce = opaque();
    tx.put("challenge", old);
    tx.put("challenge", next);
    return [old.id, next.id];
  });
  for (const id of jobs) await deliver(env, id, Date.now());
}

function cancel(tx: Change, id: string, email: string, next: string) {
  tx.forget("challenge", `原邮箱:${id}`);
  tx.forget("challenge", `新邮箱:${id}`);
  for (const address of [email, next]) {
    tx.forget("challenge", address);
    tx.writes.push(
      tx.sql("DELETE FROM records WHERE kind='proof' AND json_extract(data,'$.email')=?", address),
    );
  }
}

export async function changeEmail(
  env: Env,
  token: string,
  { oldCode, newCode }: { oldCode: string; newCode: string },
) {
  const success = await transact(env, async (tx) => {
    const me = await actor(tx, token);
    const old = await tx.get("challenge", `原邮箱:${me.id}`);
    const next = await tx.get("challenge", `新邮箱:${me.id}`);
    if (
      !old ||
      !next?.target ||
      old.target !== me.email ||
      next.expires <= tx.now ||
      !next.attempts
    )
      return false;
    const a = same(await pinFor(env, old.id, old.nonce), oldCode);
    const b = same(await pinFor(env, next.id, next.nonce), newCode);
    if (!a || !b) {
      tx.put("challenge", { ...next, attempts: next.attempts - 1 });
      return false;
    }
    await available(tx, next.target);
    cancel(tx, me.id, me.email, next.target);
    tx.effects.push({ kind: "rebind", subject: me.id });
    tx.put("member", { ...me, email: next.target });
    tx.audit(me.id, "change-email", me.id);
    return true;
  });
  requireThat(success, "请核对两个邮箱的验证码或重新获取。", 400);
}

export async function startRecovery(
  env: Env,
  token: string,
  { id, email, confirmed }: { id: string; email: string; confirmed: boolean },
) {
  const job = await transact(env, async (tx) => {
    const me = await actor(tx, token);
    const member = await tx.get("member", id);
    requireThat(me.orgAdmin && confirmed && member && !member.active);
    await available(tx, email);
    const item = challenge(tx, id, email, "重新启用");
    const previous = await tx.get("challenge", item.id);
    requireThat(!previous || tx.now - previous.sent >= 60_000, "请稍后再获取重新启用码。", 429);
    tx.put("challenge", { ...item, issuer: me.id });
    return item.id;
  });
  await deliver(env, job, Date.now());
}

export async function finishRecovery(
  env: Env,
  token: string,
  { id, code }: { id: string; code: string },
) {
  const success = await transact(env, async (tx) => {
    const me = await actor(tx, token);
    const member = await tx.get("member", id);
    requireThat(me.orgAdmin && member && !member.active);
    const item = await tx.get("challenge", `重新启用:${id}`);
    if (!item?.target || item.issuer !== me.id || item.expires <= tx.now || !item.attempts)
      return false;
    if (!same(await pinFor(env, item.id, item.nonce), code)) {
      tx.put("challenge", { ...item, attempts: item.attempts - 1 });
      return false;
    }
    await available(tx, item.target);
    cancel(tx, id, member.email, item.target);
    tx.forget("challenge", item.id);
    tx.put("member", { ...member, email: item.target, active: true, activation: tx.revision + 1 });
    tx.effects.push({ kind: "rebind", subject: id });
    tx.audit(me.id, "change-email", id);
    tx.audit(me.id, "reactivate", id);
    return true;
  });
  requireThat(success, "请核对重新启用码或重新获取。", 400);
}
