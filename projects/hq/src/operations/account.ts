import type { Env } from "../../cloudflare.config.ts";
import { deliver, pinFor } from "../admission.ts";
import { type Change, transact } from "../database.ts";
import { reconcile } from "../ledger.ts";
import { endSessions, resetSpaces, revokeIssued } from "../members.ts";
import { opaque, same } from "../secrets.ts";
import { gate, healthyLedger, seal } from "./control.ts";
import { OperatorError } from "./error.ts";

type Request = { operator: string; member: string; email: string; verified: boolean };

async function eligible(tx: Change, input: Request) {
  const { operator, member, verified, email } = input;
  if (!verified || !operator || !email)
    throw new OperatorError("Verify the account holder over an independent trusted route first.");
  const orgAdmins = await tx.list(
    "member",
    "json_extract(data,'$.active') AND json_extract(data,'$.orgAdmin')",
  );
  if (orgAdmins.length !== 1 || orgAdmins[0].id !== member)
    throw new OperatorError("Use normal Org Admin recovery with an active peer.");
  if ((await tx.list("member", "json_extract(data,'$.email')=?", email)).length)
    throw new OperatorError("Select an unused address.");
  return orgAdmins[0];
}

export async function startOperatorRecovery(env: Env, input: Request) {
  const paused = await gate(env);
  if (paused.incident !== input.member) throw new OperatorError("Check the paused account.");
  const id = `operator:${input.member}`;
  await transact(
    env,
    async (tx) => {
      await eligible(tx, input);
      const previous = await tx.get("challenge", id);
      if (previous && previous.sent + 60000 > tx.now)
        throw new OperatorError("Wait one minute before requesting another code.");
      tx.put("challenge", {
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
  await deliver(env, id, Date.now(), true);
}

export async function completeOperatorRecovery(env: Env, input: Request & { code: string }) {
  const { member, operator, email } = input;
  const { incident, epoch } = await gate(env);
  if (incident !== member) throw new OperatorError("Check the paused account.");
  const ok = await transact(
    env,
    async (tx) => {
      const old = await eligible(tx, input);
      const claim = await tx.get("challenge", `operator:${member}`);
      if (
        !claim ||
        claim.target !== email ||
        claim.operator !== operator ||
        claim.expires <= tx.now ||
        !claim.attempts
      )
        return false;
      if (!same(input.code, await pinFor(env, claim.id, claim.nonce))) {
        tx.put("challenge", { ...claim, attempts: claim.attempts - 1 });
        return false;
      }
      endSessions(tx, member);
      await revokeIssued(tx, operator, member);
      tx.writes.push(
        tx.sql(
          `DELETE FROM records WHERE (kind='challenge' AND (id IN (?,?) OR json_extract(data,'$.forMember')=?))
     OR (kind='proof' AND json_extract(data,'$.email') IN (?,?))`,
          old.email,
          email,
          member,
          old.email,
          email,
        ),
      );
      if (old.avatar) tx.forget("handle", old.avatar);
      tx.forget("member", member);
      tx.put("member", {
        ...old,
        email,
        avatar: undefined,
        contacts: "",
        bio: "",
        activation: tx.revision + 1,
      });
      await resetSpaces(tx, operator, member);
      tx.effects.push({ kind: "rebind", subject: member, reset: true });
      tx.audit(operator, "operator-recovery", member);
      tx.audit(operator, "change-email", member);
      return true;
    },
    true,
  );
  if (!ok) throw new OperatorError("Check the single-use recovery code or request a fresh one.");
  await reconcile(env);
  const report = await healthyLedger(env);
  const state = await gate(env);
  const recorded = report.committed.some(
    (row) =>
      row.revision === state.revision &&
      row.effects.some((e) => e.kind === "rebind" && e.reset && e.subject === member),
  );
  if (!recorded) throw new OperatorError("Verify the recovery commit against the final ledger.");
  await seal(env, epoch, state.revision, report.tip?.hash ?? null);
}
