import type { Env } from "../cloudflare.config.ts";
import { deliver, getChallenge, pinFor, putChallenge } from "./admission.ts";
import { type Change, requireThat } from "./database.ts";
import type { Challenge } from "./records.ts";
import { adminTx, loadMember, memberTx } from "./scope.ts";
import { opaque, same } from "./secrets.ts";

async function available(tx: Change, email: string) {
  const existing = await tx.sql("SELECT 1 FROM members WHERE email = ? LIMIT 1", email).first();
  requireThat(!existing, "此邮箱不可用，请换一个邮箱。", 409);
}

function challenge(
  tx: Change,
  member: string,
  target: string,
  purpose: "原邮箱" | "新邮箱" | "重新启用",
): Challenge {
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
  const jobs = await memberTx(env, token, async (tx, me) => {
    await available(tx, email);
    const old = challenge(tx, me.id, me.email, "原邮箱");
    const next = challenge(tx, me.id, email, "新邮箱");
    const previous = await getChallenge(tx, old.id);
    requireThat(!previous || tx.now - previous.sent >= 60_000, "请稍后再获取验证码。", 429);
    const first = await pinFor(env, old.id, old.nonce);
    while (first === (await pinFor(env, next.id, next.nonce))) next.nonce = opaque();
    putChallenge(tx, old);
    putChallenge(tx, next);
    return [old.id, next.id];
  });
  for (const id of jobs) await deliver(env, id, Date.now());
}

function cancel(tx: Change, id: string, email: string, next: string) {
  tx.writes.push(
    tx.sql(
      "DELETE FROM challenges WHERE id IN (?, ?, ?, ?)",
      `原邮箱:${id}`,
      `新邮箱:${id}`,
      email,
      next,
    ),
    tx.sql("DELETE FROM identity_proofs WHERE email IN (?, ?)", email, next),
  );
}

export async function changeEmail(
  env: Env,
  token: string,
  { oldCode, newCode }: { oldCode: string; newCode: string },
) {
  const success = await memberTx(env, token, async (tx, me) => {
    const old = await getChallenge(tx, `原邮箱:${me.id}`);
    const next = await getChallenge(tx, `新邮箱:${me.id}`);
    if (
      !old ||
      !next?.target ||
      old.target !== me.email ||
      next.expires <= tx.now ||
      !next.attempts
    )
      return false;
    tx.guard(
      "SELECT 1 FROM challenges WHERE id = ? AND nonce = ? AND attempts = ?",
      next.id,
      next.nonce,
      next.attempts,
    );
    const a = same(await pinFor(env, old.id, old.nonce), oldCode);
    const b = same(await pinFor(env, next.id, next.nonce), newCode);
    if (!a || !b) {
      tx.writes.push(
        tx.sql(
          "UPDATE challenges SET attempts = attempts - 1 WHERE id = ? AND nonce = ?",
          next.id,
          next.nonce,
        ),
      );
      return false;
    }
    await available(tx, next.target);
    cancel(tx, me.id, me.email, next.target);
    tx.writes.push(
      tx.sql(
        "UPDATE members SET email = ?, auth_version = auth_version + 1, updated_at = ? WHERE id = ?",
        next.target,
        tx.mark,
        me.id,
      ),
    );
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
  const job = await adminTx(env, token, async (tx, me) => {
    const member = await loadMember(tx, id);
    requireThat(confirmed && member && !member.active);
    await available(tx, email);
    const item = challenge(tx, id, email, "重新启用");
    const previous = await getChallenge(tx, item.id);
    requireThat(!previous || tx.now - previous.sent >= 60_000, "请稍后再获取重新启用码。", 429);
    putChallenge(tx, { ...item, issuer: me.id });
    return item.id;
  });
  await deliver(env, job, Date.now());
}

export async function finishRecovery(
  env: Env,
  token: string,
  { id, code }: { id: string; code: string },
) {
  const success = await adminTx(env, token, async (tx, me) => {
    const member = await loadMember(tx, id);
    requireThat(member && !member.active);
    tx.guard(
      "SELECT 1 FROM members WHERE id = ? AND active = 0 AND auth_version = ?",
      id,
      member.authVersion ?? 1,
    );
    const item = await getChallenge(tx, `重新启用:${id}`);
    if (!item?.target || item.issuer !== me.id || item.expires <= tx.now || !item.attempts)
      return false;
    tx.guard(
      "SELECT 1 FROM challenges WHERE id = ? AND nonce = ? AND attempts = ?",
      item.id,
      item.nonce,
      item.attempts,
    );
    if (!same(await pinFor(env, item.id, item.nonce), code)) {
      tx.writes.push(
        tx.sql(
          "UPDATE challenges SET attempts = attempts - 1 WHERE id = ? AND nonce = ?",
          item.id,
          item.nonce,
        ),
      );
      return false;
    }
    await available(tx, item.target);
    cancel(tx, id, member.email, item.target);
    tx.writes.push(
      tx.sql("DELETE FROM challenges WHERE id = ?", item.id),
      tx.sql(
        `UPDATE members
         SET email = ?, active = 1, activation_at = ?, auth_version = auth_version + 1, updated_at = ?
         WHERE id = ?`,
        item.target,
        tx.mark,
        tx.mark,
        id,
      ),
    );
    tx.audit(me.id, "change-email", id);
    tx.audit(me.id, "reactivate", id);
    return true;
  });
  requireThat(success, "请核对重新启用码或重新获取。", 400);
}
