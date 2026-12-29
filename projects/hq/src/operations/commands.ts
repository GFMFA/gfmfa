import { z } from "zod";
import type { Env } from "../../cloudflare.config.ts";
import { completeOperatorRecovery, startOperatorRecovery } from "./account.ts";
import { snapshot } from "./backup.ts";
import { reopen, revokeIncident } from "./control.ts";
import { OperatorError } from "./error.ts";
import { checkpoint, restoreBookmark, restoreSnapshot } from "./recovery.ts";

const receipt = z.strictObject({
  id: z.uuid(),
  key: z.string().regex(/^(snapshots|cold)\/[a-f0-9-]+\/manifest\.json$/),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  at: z.int().positive(),
  cutoff: z.int().positive(),
});
const account = {
  member: z.uuid(),
  operator: z.uuid(),
  verified: z.literal(true),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
};
const actions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("snapshot") }),
  z.strictObject({ action: z.literal("checkpoint") }),
  z.strictObject({ action: z.literal("revoke"), orgAdmin: z.uuid(), verified: z.literal(true) }),
  z.strictObject({ action: z.literal("start"), ...account }),
  z.strictObject({ action: z.literal("complete"), ...account, code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ action: z.literal("restore"), source: receipt, proof: z.uuid() }),
  z.strictObject({ action: z.literal("bookmark"), proof: z.uuid() }),
  z.strictObject({ action: z.literal("reopen") }),
]);

async function execute(env: Env, input: string) {
  const parsed = actions.safeParse(JSON.parse(input));
  if (!parsed.success)
    throw new OperatorError("Invalid operation. Check the command and parameters.");
  const command = parsed.data;
  switch (command.action) {
    case "snapshot": {
      const source = await snapshot(env);
      if (!source)
        throw new OperatorError(
          "Snapshot cancelled. Verify bootstrap and the current export catalogue.",
        );
      return { source };
    }
    case "checkpoint":
      return { proof: await checkpoint(env) };
    case "restore":
      return restoreSnapshot(env, command.source, command.proof);
    case "bookmark":
      return restoreBookmark(env, command.proof);
    case "revoke":
      return revokeIncident(env, command);
    case "start":
      return startOperatorRecovery(env, command);
    case "complete":
      return completeOperatorRecovery(env, command);
    case "reopen":
      return reopen(env);
  }
}

export async function runOperation(env: Env) {
  const db = env.DB;
  const job = await db
    .prepare(`SELECT id,input,state,mode,issued,unixepoch()-issued AS age,
  epoch=(SELECT epoch FROM gate WHERE id=1) AS current FROM operations WHERE state IN ('queued','running') LIMIT 1`)
    .first<{
      id: string;
      input: string;
      mode: string;
      age: number;
      current: number;
      state: string;
    }>();
  if (!job) return false;
  const running = job.state === "running";
  if (running && job.age < 1200) return false;
  if (running || !job.current || job.mode !== env.MAINTENANCE || job.age >= 180) {
    const error = running
      ? "Missing outcome. Verify the incident before any retry."
      : "Expired command or different incident. Check maintenance mode and submit again.";
    await db
      .prepare("UPDATE operations SET input=NULL,state='failed',output=? WHERE id=? AND state=?")
      .bind(JSON.stringify({ error }), job.id, job.state)
      .run();
    return false;
  }
  const claimed = await db
    .prepare(`UPDATE operations SET state='running',input=NULL WHERE id=? AND state='queued'
  AND epoch=(SELECT epoch FROM gate WHERE id=1)`)
    .bind(job.id)
    .run();
  if (!claimed.meta.changes) return false;
  let output: unknown;
  let state = "done";
  try {
    output = await execute(env, job.input);
  } catch (error) {
    output = {
      error:
        error instanceof OperatorError
          ? error.message
          : "Operation interrupted. Check the incident and evidence before retrying.",
    };
    state = "failed";
  }
  await db
    .prepare("UPDATE operations SET state=?,output=? WHERE id=? AND state='running'")
    .bind(state, JSON.stringify(output ?? {}), job.id)
    .run();
  return true;
}
