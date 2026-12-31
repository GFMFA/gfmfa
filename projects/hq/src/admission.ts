import type { Env } from "../cloudflare.config.ts";
import { unreadCountSql } from "./activity.ts";
import {
  type Change,
  MEMBER_COLS,
  type MemberRow,
  readConsistent,
  requireThat,
  tagRead,
  toMember,
  transact,
} from "./database.ts";
import type { Challenge, Invitation } from "./records.ts";
import { insertSpace, loadMember, newSpace, readAccess, spaceListStmts, summary } from "./scope.ts";
import { checksum, digest, opaque, same } from "./secrets.ts";

const minute = 60_000;

export interface ChallengeRow {
  id: string;
  email: string | null;
  for_member_id: string | null;
  operator_id: string | null;
  purpose: Challenge["purpose"] | null;
  issuer_id: string | null;
  invitation_id: string | null;
  nonce: string;
  code_hash: string | null;
  sent_at: number;
  expires_at: number;
  attempts: number;
  due_at: number | null;
  failures: number;
}

export function toChallenge(row: ChallengeRow): Challenge {
  return {
    id: row.id,
    target: row.email ?? undefined,
    forMember: row.for_member_id ?? undefined,
    operator: row.operator_id ?? undefined,
    purpose: row.purpose ?? undefined,
    issuer: row.issuer_id ?? undefined,
    invitation: row.invitation_id ?? undefined,
    nonce: row.nonce,
    codeHash: row.code_hash ?? undefined,
    sent: row.sent_at,
    expires: row.expires_at,
    attempts: row.attempts,
    due: row.due_at,
    failures: row.failures,
  };
}

export interface InvitationRow {
  id: string;
  audit_id: string;
  issuer_id: string;
  operation_id: string;
  email: string | null;
  uses: number;
  hours: number;
  note: string;
  revoked: number;
  redeemed: string;
  created_at: number;
  expires_at: number;
  due_at: number | null;
  failures: number;
  version: number;
}

export function toInvitation(row: InvitationRow): Invitation {
  return {
    id: row.id,
    auditId: row.audit_id,
    issuer: row.issuer_id,
    operation: row.operation_id,
    email: row.email ?? undefined,
    uses: row.uses,
    hours: row.hours,
    note: row.note,
    revoked: Boolean(row.revoked) || undefined,
    redeemed: JSON.parse(row.redeemed) as string[],
    expires: row.expires_at,
    due: row.due_at,
    failures: row.failures,
    version: row.version,
  };
}

export function putChallenge(tx: Change, item: Challenge) {
  tx.writes.push(
    tx.sql(
      `INSERT OR REPLACE INTO challenges(
        id, email, for_member_id, operator_id, purpose, issuer_id, invitation_id,
        nonce, code_hash, sent_at, expires_at, attempts, due_at, failures
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      item.id,
      item.target ?? null,
      item.forMember ?? null,
      item.operator ?? null,
      item.purpose ?? null,
      item.issuer ?? null,
      item.invitation ?? null,
      item.nonce,
      item.codeHash ?? null,
      item.sent,
      item.expires,
      item.attempts,
      item.due,
      item.failures,
    ),
  );
}

export async function getChallenge(tx: Change, id: string): Promise<Challenge | undefined> {
  const row = await tx
    .sql(
      `SELECT id, email, for_member_id, operator_id, purpose, issuer_id, invitation_id,
       nonce, code_hash, sent_at, expires_at, attempts, due_at, failures
       FROM challenges WHERE id = ?`,
      id,
    )
    .first<ChallengeRow>();
  return row ? toChallenge(row) : undefined;
}

export function invitationState(item: Invitation, now: number) {
  if (item.revoked) return "revoked";
  if (item.redeemed.length >= item.uses) return "exhausted";
  return item.expires <= now ? "expired" : "valid";
}

async function recipient(tx: Change, env: Env, email: string, invitation?: string) {
  const memberRow = await tx
    .sql(`SELECT ${MEMBER_COLS} FROM members WHERE email = ?`, email)
    .first<MemberRow>();
  if (memberRow) {
    const member = toMember(memberRow);
    tx.advance(member.updatedAt);
    return member.active && email.includes("@") ? member : null;
  }
  if (invitation) {
    const row = await tx
      .sql(
        `SELECT id, audit_id, issuer_id, operation_id, email, uses, hours, note, revoked,
         redeemed, created_at, expires_at, due_at, failures, version
         FROM invitations WHERE id = ?`,
        invitation,
      )
      .first<InvitationRow>();
    const item = row ? toInvitation(row) : undefined;
    return item &&
      invitationState(item, tx.now) === "valid" &&
      (!item.email || item.email === email)
      ? "invitation"
      : null;
  }
  const commons = await tx.sql("SELECT 1 FROM spaces WHERE id = 'commons'").first();
  return email === env.OWNER && !commons ? "bootstrap" : null;
}

function signIn(tx: Change, id: string) {
  const session = opaque();
  tx.writes.push(
    tx.sql(
      "INSERT INTO sessions(id, member_id, expires_at) VALUES (?, ?, ?)",
      session,
      id,
      tx.now + 30 * 24 * 60 * minute,
    ),
  );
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
    const previous = await getChallenge(tx, email);
    if (previous && tx.now - previous.sent < minute) return;
    let nonce = opaque();
    if (previous) {
      const old = await pinFor(env, email, previous.nonce);
      while (old === (await pinFor(env, email, nonce))) nonce = opaque();
    }
    putChallenge(tx, {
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
    async (tx) => {
      const { results } = await tx
        .sql(
          `SELECT id FROM challenges
           WHERE due_at IS NOT NULL AND due_at <= ? AND (operator_id IS NOT NULL) = ?
           ORDER BY due_at LIMIT 20`,
          time,
          Number(offline),
        )
        .all<{ id: string }>();
      return results;
    },
    offline,
  );
  for (const row of due) await deliver(env, row.id, time, offline);
}

export async function deliver(env: Env, email: string, time: number, offline = false) {
  const pending = await transact(
    env,
    async (tx) => {
      const item = await getChallenge(tx, email);
      if (!item || !!item.operator !== offline || item.due === null || item.due > time) return;
      if (offline) {
        const incident = await tx
          .sql("SELECT incident FROM installation WHERE id = 1 AND closed = 1")
          .first<string>("incident");
        if (incident !== item.forMember) return;
      }
      const issuer = item.issuer ? await loadMember(tx, item.issuer) : null;
      const eligible = item.issuer
        ? issuer?.active &&
          issuer.orgAdmin &&
          item.forMember &&
          !(await loadMember(tx, item.forMember))?.active
        : item.forMember
          ? (await loadMember(tx, item.forMember))?.active
          : await recipient(tx, env, email, item.invitation);
      if (item.expires <= time || !item.attempts || !eligible) {
        tx.writes.push(
          tx.sql("DELETE FROM challenges WHERE id = ? AND nonce = ?", email, item.nonce),
        );
        return;
      }
      tx.guard("SELECT 1 FROM challenges WHERE id = ? AND nonce = ?", email, item.nonce);
      tx.writes.push(
        tx.sql(
          "UPDATE challenges SET due_at = ? WHERE id = ? AND nonce = ?",
          time + 2 * minute,
          email,
          item.nonce,
        ),
      );
      return item;
    },
    offline,
  );
  if (!pending) return;
  const name = [env.ORG_SHORT_NAME, "HQ"].filter(Boolean).join(" ");
  const code = await pinFor(env, email, pending.nonce);
  const codeHash = pending.operator ? await checksum(`${pending.nonce}:${code}`) : null;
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
      const current = await getChallenge(tx, email);
      if (current?.nonce === pending.nonce) {
        tx.writes.push(
          tx.sql(
            "UPDATE challenges SET due_at = ?, failures = ?, code_hash = coalesce(?, code_hash) WHERE id = ? AND nonce = ?",
            due,
            pending.failures + 1,
            codeHash,
            email,
            pending.nonce,
          ),
        );
      }
    },
    offline,
  );
}

export async function verifyCode(
  env: Env,
  { email, code, invitation }: { email: string; code: string; invitation?: string },
): Promise<{ session: string; proof?: never } | { session?: never; proof: string }> {
  const result = await transact(env, async (tx) => {
    const challenge = await getChallenge(tx, email);
    if (
      !challenge ||
      challenge.invitation !== invitation ||
      challenge.expires <= tx.now ||
      !challenge.attempts
    )
      return;
    tx.guard(
      "SELECT 1 FROM challenges WHERE id = ? AND nonce = ? AND attempts = ?",
      email,
      challenge.nonce,
      challenge.attempts,
    );
    if (!same(await pinFor(env, email, challenge.nonce), code)) {
      tx.writes.push(
        tx.sql(
          "UPDATE challenges SET attempts = attempts - 1 WHERE id = ? AND nonce = ?",
          email,
          challenge.nonce,
        ),
      );
      return;
    }
    tx.writes.push(tx.sql("DELETE FROM challenges WHERE id = ?", email));
    const target = await recipient(tx, env, email, invitation);
    requireThat(target, "请重新验证邮箱。", 403);
    if (typeof target === "object") {
      tx.guard(
        "SELECT 1 FROM members WHERE id = ? AND active = 1 AND auth_version = ?",
        target.id,
        target.authVersion ?? 1,
      );
      return signIn(tx, target.id);
    }
    const proof = opaque();
    tx.writes.push(
      tx.sql(
        "INSERT INTO identity_proofs(id, invitation_id, email, expires_at) VALUES (?, ?, ?, ?)",
        proof,
        invitation ?? null,
        email,
        tx.now + 10 * minute,
      ),
    );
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
    const claim = await tx
      .sql("SELECT id, invitation_id, email, expires_at FROM identity_proofs WHERE id = ?", proof)
      .first<{ id: string; invitation_id: string | null; email: string; expires_at: number }>();
    requireThat(claim && claim.expires_at > tx.now, "请重新验证邮箱。", 403);
    requireThat(realName.trim(), "请填写真实姓名。", 400);
    tx.guard("SELECT 1 FROM identity_proofs WHERE id = ? AND expires_at > ?", proof, tx.now);
    tx.writes.push(tx.sql("DELETE FROM identity_proofs WHERE id = ?", proof));
    const id = opaque();
    const target = await recipient(tx, env, claim.email, claim.invitation_id ?? undefined);
    requireThat(
      target === "bootstrap" || target === "invitation",
      "邀请已失效，请联系组织管理员。",
      409,
    );
    const cleanReal = realName.trim();
    const cleanDisplay = displayName?.trim() ?? "";
    const { nameKeys } = await import("./pinyin.ts");
    const keys = nameKeys(cleanReal, cleanDisplay);
    tx.writes.push(
      tx.sql(
        `INSERT INTO members(
          id, email, real_name, display_name, bio, contacts, avatar_handle_id,
          org_admin, active, activation_at, profile_version, auth_version, updated_at, name_keys
        ) VALUES (?, ?, ?, ?, '', '', NULL, ?, 1, ?, 1, 1, ?, ?)`,
        id,
        claim.email,
        cleanReal,
        cleanDisplay,
        Number(target === "bootstrap"),
        tx.mark,
        tx.mark,
        JSON.stringify(keys),
      ),
    );
    tx.audit(id, "admit", id);
    if (target === "bootstrap") {
      tx.audit(id, "promote", id);
      insertSpace(tx, newSpace(tx, "广场"));
    } else {
      const inviteRow = await tx
        .sql(
          `SELECT id, audit_id, issuer_id, operation_id, email, uses, hours, note, revoked,
           redeemed, created_at, expires_at, due_at, failures, version
           FROM invitations WHERE id = ?`,
          claim.invitation_id ?? "",
        )
        .first<InvitationRow>();
      requireThat(inviteRow);
      const invite = toInvitation(inviteRow);
      requireThat(
        invitationState(invite, tx.now) === "valid" &&
          (!invite.email || invite.email === claim.email),
        "邀请已失效，请联系组织管理员。",
        409,
      );
      tx.guard(
        `SELECT 1 FROM invitations
         WHERE id = ? AND version = ? AND revoked = 0 AND expires_at > ? AND json_array_length(redeemed) < uses`,
        invite.id,
        invite.version ?? 1,
        tx.now,
      );
      tx.audit(id, "redeem", invite.auditId);
      tx.writes.push(
        tx.sql(
          "UPDATE invitations SET redeemed = ?, due_at = NULL, version = version + 1 WHERE id = ?",
          JSON.stringify([...invite.redeemed, id]),
          invite.id,
        ),
      );
    }
    return signIn(tx, id);
  });
}

export async function home(
  env: Env,
  token: string,
  { descriptions }: { descriptions?: boolean } = {},
) {
  return readConsistent(env, async (r) => {
    const res = await r.batch([
      r.actor(token),
      ...spaceListStmts(r, token, descriptions),
      unreadCountSql(r.db, token, r.now),
    ]);
    const { me, visible } = readAccess(r, res[0], [res[1], res[2], res[3], res[4]]);
    const unread = (res[5].results[0] as { n: number } | undefined)?.n ?? 0;
    const spaces = visible.sort(
      (a, b) => Number(b.commons) - Number(a.commons) || a.created - b.created,
    );
    return tagRead(
      {
        me,
        unread,
        revision: r.revision,
        spaces: spaces.map((space) => ({
          ...summary(space, me),
          ...(descriptions && { description: space.description }),
        })),
      },
      r.revision,
      r.token,
    );
  });
}
