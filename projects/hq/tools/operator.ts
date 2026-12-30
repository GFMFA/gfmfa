import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Env } from "../cloudflare.config.ts";
import { completeOperatorRecovery, startOperatorRecovery } from "../src/operations/account.ts";
import { backup, restoreSnapshot, sanitize } from "../src/operations/backup.ts";
import {
  audit,
  OperatorError,
  pause,
  type Query,
  reopen,
  status,
} from "../src/operations/control.ts";

export type { Query };

const accountFields = {
  member: z.uuid(),
  operator: z.uuid(),
  verified: z.literal(true),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
};

const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("pause"), subject: z.string().min(1) }),
  z.strictObject({ action: z.literal("reopen") }),
  z.strictObject({ action: z.literal("audit"), after: z.int().nonnegative().optional() }),
  z.strictObject({ action: z.literal("backup") }),
  z.strictObject({
    action: z.literal("restore"),
    key: z.string().optional(),
    file: z.string().optional(),
  }),
  z.strictObject({ action: z.literal("sanitize") }),
  z.strictObject({ action: z.literal("start"), ...accountFields }),
  z.strictObject({
    action: z.literal("complete"),
    ...accountFields,
    code: z.string().regex(/^\d{6}$/),
  }),
]);

export async function runOperatorAction(
  env: Env,
  input: Record<string, unknown>,
  options: { sendNow?: boolean } = {},
): Promise<Record<string, unknown>> {
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) {
    throw new OperatorError("Invalid operator command. Check action name and parameters.");
  }
  const cmd = parsed.data;
  switch (cmd.action) {
    case "status":
      return await status(env);
    case "pause": {
      if (
        cmd.subject !== "transfer" &&
        cmd.subject !== "restore" &&
        cmd.subject !== "maintenance" &&
        !z.uuid().safeParse(cmd.subject).success
      ) {
        throw new OperatorError(
          "Specify maintenance, transfer, restore, or the affected Member UUID.",
        );
      }
      return await pause(env, { incident: cmd.subject });
    }
    case "reopen":
      return await reopen(env);
    case "audit":
      return { records: await audit(env, cmd.after ?? 0) };
    case "backup": {
      const receipt = await backup(env, Date.now(), false);
      if (!receipt) {
        throw new OperatorError("Backup skipped. Verify that HQ has been bootstrapped.");
      }
      return { backup: receipt };
    }
    case "restore": {
      if (!cmd.key && !cmd.file) {
        throw new OperatorError("Specify either an R2 key or a local snapshot file path.");
      }
      if (cmd.key && cmd.file) {
        throw new OperatorError("Specify either key or file, not both.");
      }
      const source = cmd.file ? new Uint8Array(await readFile(cmd.file)) : (cmd.key as string);
      return await restoreSnapshot(env, source);
    }
    case "sanitize":
      return await sanitize(env);
    case "start":
      return await startOperatorRecovery(env, cmd, options);
    case "complete":
      return await completeOperatorRecovery(env, cmd);
  }
}
