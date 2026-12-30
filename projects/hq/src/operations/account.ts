import type { Env } from "../../cloudflare.config.ts";
import { deliver, getChallenge, pinFor, putChallenge } from "../admission.ts";
import { type Change, type MemberRow, toMember, transact } from "../database.ts";
import { endSessions, resetIdentity, resetSpaces, revokeIssued } from "../members.ts";
import { checksum, opaque, same } from "../secrets.ts";
import { OperatorError, requirePaused } from "./control.ts";

export interface OperatorRecoveryRequest {
  operator: string;
  member: string;
  email: string;
  verified: boolean;
}

async function eligible(tx: Change, input: OperatorRecoveryRequest) {
  const { operator, member, verified, email } = input;
  if (!verified || !operator || !email) {
    throw new OperatorError("Verify the account holder over an independent trusted route first.");
  }
  const { results } = await tx
    .sql(
      `SELECT id, email, real_name, display_name, bio, contacts, avatar_handle_id,
       org_admin, active, activation_at, profile_version, auth_version, name_keys
       FROM members WHERE active = 1 AND org_admin = 1`,
    )
    .all<MemberRow>();
  if (results.length !== 1 || results[0].id !== member) {
    throw new OperatorError("Use normal Org Admin recovery with an active peer.");
  }
  const existing = await tx.sql("SELECT 1 FROM members WHERE email = ? LIMIT 1", email).first();
  if (existing) throw new OperatorError("Select an unused address.");
  return toMember(results[0]);
}

export async function startOperatorRecovery(
  env: Env,
  input: OperatorRecoveryRequest,
  options: { sendNow?: boolean } = {},
) {
  const paused = await requirePaused(env);
  if (paused.incident !== input.member) throw new OperatorError("Check the paused account.");
  const id = `operator:${input.member}`;
  await transact(
    env,
    async (tx) => {
      await eligible(tx, input);
      const previous = await getChallenge(tx, id);
      if (previous && previous.sent + 60000 > tx.now) {
        throw new OperatorError("Wait one minute before requesting another code.");
      }
      putChallenge(tx, {
        id,
        forMember: input.member,
        target: input.email,
        operator: input.operator,
        nonce: opaque(),
        purpose: "找回账号",
        sent: tx.now,
        expires: tx.now + 600000,
        due: tx.now,
        attempts: 5,
        failures: 0,
      });
    },
    true,
  );
  if (options.sendNow !== false && env.EMAIL) {
    await deliver(env, id, Date.now(), true);
  }
  return { queued: true };
}

export async function completeOperatorRecovery(
  env: Env,
  input: OperatorRecoveryRequest & { code: string },
) {
  const { member, operator, email } = input;
  const paused = await requirePaused(env);
  if (paused.incident !== member) throw new OperatorError("Check the paused account.");
  const ok = await transact(
    env,
    async (tx) => {
      const old = await eligible(tx, input);
      const claim = await getChallenge(tx, `operator:${member}`);
      if (
        !claim ||
        claim.target !== email ||
        claim.operator !== operator ||
        claim.expires <= tx.now ||
        !claim.attempts
      ) {
        return false;
      }
      tx.guard(
        "SELECT 1 FROM challenges WHERE id = ? AND nonce = ? AND attempts = ?",
        claim.id,
        claim.nonce,
        claim.attempts,
      );
      tx.guard(
        "SELECT 1 FROM members WHERE id = ? AND active = 1 AND org_admin = 1 AND auth_version = ?",
        old.id,
        old.authVersion ?? 1,
      );
      let valid = false;
      if (claim.codeHash) {
        valid = same(await checksum(`${claim.nonce}:${input.code}`), claim.codeHash);
      } else if (env.KEY) {
        valid = same(input.code, await pinFor(env, claim.id, claim.nonce));
      }
      if (!valid) {
        tx.writes.push(
          tx.sql(
            "UPDATE challenges SET attempts = attempts - 1 WHERE id = ? AND nonce = ?",
            claim.id,
            claim.nonce,
          ),
        );
        return false;
      }
      endSessions(tx, member);
      await revokeIssued(tx, operator, member);
      tx.writes.push(
        tx.sql(
          "DELETE FROM challenges WHERE id IN (?, ?, ?) OR for_member_id = ?",
          old.email,
          email,
          claim.id,
          member,
        ),
        tx.sql("DELETE FROM identity_proofs WHERE email IN (?, ?)", old.email, email),
      );
      resetIdentity(tx, old, { email, activation: tx.mark });
      await resetSpaces(tx, operator, member);
      tx.audit(operator, "operator-recovery", member);
      tx.audit(operator, "change-email", member);
      return true;
    },
    true,
  );
  if (!ok) throw new OperatorError("Check the single-use recovery code or request a fresh one.");
  return { member, recovered: true };
}
