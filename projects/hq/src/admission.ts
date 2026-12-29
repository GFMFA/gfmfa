import type { Env } from "../cloudflare.config.ts";
import { unreadCountSql } from "./activity.ts";
import {
  actorStmt,
  type Change,
  parseRows,
  readBatch,
  requireActor,
  requireThat,
  transact,
} from "./database.ts";
import type { Invitation, Space } from "./records.ts";
import { canRead, newSpace, summary } from "./scope.ts";
import { digest, opaque, same } from "./secrets.ts";

const minute = 60_000;

export function invitationState(item: Invitation, now: number) {
  if (item.revoked) return "revoked";
  if (item.redeemed.length >= item.uses) return "exhausted";
  return item.expires <= now ? "expired" : "valid";
}

async function recipient(tx: Change, env: Env, email: string, invitation?: string) {
  const [member] = await tx.list("member", "email=?", email);
  if (member) return member.active && email.includes("@") ? member : null;
  if (invitation) {
    const item = await tx.get("invitation", invitation);
    return item &&
      invitationState(item, tx.now) === "valid" &&
      (!item.email || item.email === email)
      ? "invitation"
      : null;
  }
  return email === env.OWNER && !(await tx.get("space", "commons")) ? "bootstrap" : null;
}

function signIn(tx: Change, id: string) {
  const session = opaque();
  tx.put("session", { id: session, member: id, expires: tx.now + 30 * 24 * 60 * minute });
  return { session };
}

export async function pinFor(env: Env, email: string, nonce: string) {
  const hash = atob(await digest(env.KEY, "login", email, nonce));
  const value = new DataView(Uint8Array.from(hash, (c) => c.charCodeAt(0)).buffer).getUint32(0);
  return String(value % 1_000_000).padStart(6, "0");
}

export async function requestCode(
  env: Env,
  { email, invitation }: { email: string; invitation?: string },
) {
  const ready = await transact(env, async (tx) => {
    if (!(await recipient(tx, env, email, invitation))) return;
    const previous = await tx.get("challenge", email);
    if (previous && tx.now - previous.sent < minute) return;
    let nonce = opaque();
    if (previous) {
      const old = await pinFor(env, email, previous.nonce);
      while (old === (await pinFor(env, email, nonce))) nonce = opaque();
    }
    tx.put("challenge", {
      id: email,
      invitation,
      nonce,
      expires: tx.now + 10 * minute,
      attempts: 5,
      failures: 0,
      sent: tx.now,
      due: tx.now,
    });
    return tx.now;
  });
  if (ready) await deliver(env, email, ready);
  return {};
}

export function retryTime(error: unknown, time: number, failures: number) {
  const reason = error instanceof Error && "code" in error ? error.code : null;
  if (reason === "E_DAILY_LIMIT_EXCEEDED") return time + 4 * minute;
  if (reason === "E_RATE_LIMIT_EXCEEDED" || reason === "E_INTERNAL_SERVER_ERROR")
    return time + minute * 2 ** Math.min(failures, 6);
  console.warn(
    JSON.stringify({
      event: "email-rejected",
      reason: typeof reason === "string" && /^E_[A-Z_]+$/.test(reason) ? reason : "unknown",
    }),
  );
  return null;
}

export async function sendDue(env: Env, time: number, offline = false) {
  const due = await transact(
    env,
    (tx) =>
      tx.list(
        "challenge",
        `due<=? AND (json_extract(data,'$.operator') IS NOT NULL)=? ORDER BY due LIMIT 20`,
        time,
        Number(offline),
      ),
    offline,
  );
  for (const row of due) await deliver(env, row.id, time, offline);
}

export async function deliver(env: Env, email: string, time: number, offline = false) {
  const pending = await transact(
    env,
    async (tx) => {
      const item = await tx.get("challenge", email);
      if (!item || !!item.operator !== offline || item.due === null || item.due > time) return;
      if (offline) {
        const incident = await tx
          .sql("SELECT incident FROM gate WHERE closed=1")
          .first<string>("incident");
        if (incident !== item.forMember) return;
      }
      const issuer = item.issuer ? await tx.get("member", item.issuer) : null;
      const eligible = item.issuer
        ? issuer?.active &&
          issuer.orgAdmin &&
          item.forMember &&
          !(await tx.get("member", item.forMember))?.active
        : item.forMember
          ? (await tx.get("member", item.forMember))?.active
          : await recipient(tx, env, email, item.invitation);
      if (item.expires <= time || !item.attempts || !eligible) {
        tx.forget("challenge", email);
        return;
      }
      tx.put("challenge", { ...item, due: time + 2 * minute });
      return item;
    },
    offline,
  );
  if (!pending) return;
  const name = [env.ORG_SHORT_NAME, "HQ"].filter(Boolean).join(" ");
  const code = await pinFor(env, email, pending.nonce);
  let due: number | null = null;
  try {
    await env.EMAIL.send({
      to: pending.target ?? email,
      from: { email: env.FROM, name },
      subject:
        name +
        (pending.operator
          ? " 找回账号"
          : pending.issuer
            ? " 重新启用成员"
            : pending.purpose
              ? " 更换邮箱验证码"
              : " 登录验证码"),
      text: pending.operator
        ? "找回码为 " +
          code +
          "，申请后 10 分钟内有效。请仅通过原有联系渠道告知正在协助你的运维人员。请勿提供登录验证码。"
        : pending.issuer
          ? "重新启用码为 " +
            code +
            "，申请后 10 分钟内有效。仅在你本人申请更换已丢失的邮箱时，通过原有联系渠道告知正在协助你的组织管理员。请勿提供登录验证码。"
          : (pending.purpose ? `你正在更换登录邮箱。${pending.purpose}` : "") +
            "验证码为 " +
            code +
            "，申请后 10 分钟内有效。请勿转发。",
    });
  } catch (error) {
    due = retryTime(error, time, pending.failures);
  }
  await transact(
    env,
    async (tx) => {
      const current = await tx.get("challenge", email);
      if (current?.nonce === pending.nonce)
        tx.put("challenge", { ...current, due, failures: pending.failures + 1 });
    },
    offline,
  );
}

export async function verifyCode(
  env: Env,
  { email, code, invitation }: { email: string; code: string; invitation?: string },
): Promise<{ session: string; proof?: never } | { session?: never; proof: string }> {
  const result = await transact(env, async (tx) => {
    const challenge = await tx.get("challenge", email);
    if (
      !challenge ||
      challenge.invitation !== invitation ||
      challenge.expires <= tx.now ||
      !challenge.attempts
    )
      return;
    if (!same(await pinFor(env, email, challenge.nonce), code)) {
      tx.put("challenge", { ...challenge, attempts: challenge.attempts - 1 });
      return;
    }
    tx.forget("challenge", email);
    const target = await recipient(tx, env, email, invitation);
    requireThat(target, "请重新验证邮箱。", 403);
    if (typeof target === "object") return signIn(tx, target.id);
    const proof = opaque();
    tx.put("proof", { id: proof, email, invitation, expires: tx.now + 10 * minute });
    return { proof };
  });
  requireThat(result, "验证码有误或已过期，请核对或重新获取。", 400);
  return result;
}

export async function join(
  env: Env,
  { proof, realName, displayName }: { proof: string; realName: string; displayName?: string },
) {
  return transact(env, async (tx) => {
    const claim = await tx.get("proof", proof);
    requireThat(claim && claim.expires > tx.now, "请重新验证邮箱。", 403);
    requireThat(realName.trim(), "请填写真实姓名。", 400);
    tx.forget("proof", proof);
    const id = opaque();
    const target = await recipient(tx, env, claim.email, claim.invitation);
    requireThat(
      target === "bootstrap" || target === "invitation",
      "邀请已失效，请联系组织管理员。",
      409,
    );
    tx.audit(id, "admit", id);
    if (target === "bootstrap") {
      tx.audit(id, "promote", id);
      tx.put("space", newSpace(tx, "广场"));
    } else {
      const invite = await tx.get("invitation", claim.invitation ?? "");
      requireThat(invite);
      tx.audit(id, "redeem", invite.auditId);
      tx.put("invitation", { ...invite, redeemed: [...invite.redeemed, id], due: null });
    }
    const cleanReal = realName.trim();
    const cleanDisplay = displayName?.trim() ?? "";
    const { nameKeys } = await import("./pinyin.ts");
    tx.put("member", {
      id,
      profileVersion: 1,
      email: claim.email,
      realName: cleanReal,
      displayName: cleanDisplay,
      bio: "",
      contacts: "",
      orgAdmin: target === "bootstrap",
      active: true,
      activation: tx.revision + 1,
      keys: nameKeys(cleanReal, cleanDisplay),
    });
    return signIn(tx, id);
  });
}

export async function home(
  env: Env,
  token: string,
  { descriptions }: { descriptions?: boolean } = {},
) {
  const { results, revision } = await readBatch(env, (db, now) => [
    actorStmt(db, token, now),
    db.prepare("SELECT data FROM current WHERE kind='space'"),
    unreadCountSql(db, token, now),
  ]);
  const me = requireActor(results[0] as D1Result<{ data: string }>);
  const all = parseRows<Space>(results[1] as D1Result<{ data: string }>);
  const unread = (results[2].results[0] as { n: number } | undefined)?.n ?? 0;
  const spaces = all
    .filter((space) => canRead(space, me))
    .sort((a, b) => Number(b.commons) - Number(a.commons) || a.created - b.created);
  return {
    me,
    unread,
    revision,
    spaces: spaces.map((space) => ({
      ...summary(space, me),
      ...(descriptions && { description: space.description }),
    })),
  };
}
