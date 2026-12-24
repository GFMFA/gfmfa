import { readFileSync } from "node:fs";
import { checkBranchName } from "./commit-msg.ts";
import { gitText, RepoError } from "./git.ts";
import { runVerify } from "./verify.ts";

const HEADS_PREFIX = "refs/heads/";
const ZERO_SHA = "0000000000000000000000000000000000000000";

export interface PushUpdate {
  localRef: string;
  localSha: string;
  remoteRef: string;
  remoteSha: string;
}

export function parsePrePushStdin(raw: string): PushUpdate[] {
  const updates: PushUpdate[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 4) {
      throw new RepoError(`unexpected pre-push stdin line: ${trimmed}`);
    }
    updates.push({
      localRef: parts[0] ?? "",
      localSha: parts[1] ?? "",
      remoteRef: parts[2] ?? "",
      remoteSha: parts[3] ?? "",
    });
  }
  return updates;
}

export function checkCleanWorkingTree(repoRoot: string): void {
  const status = gitText(["status", "--porcelain", "--untracked-files=all"], { cwd: repoRoot });
  if (status.returncode !== 0) {
    throw new RepoError(`git status failed: ${status.stderr.trim()}`);
  }
  if (status.stdout.trim()) {
    throw new RepoError(
      "pre-push requires a clean working tree; commit, stash, or remove uncommitted changes first",
    );
  }
}

export function checkUpdatesMatchHead(repoRoot: string, updates: readonly PushUpdate[]): boolean {
  const nonDeletes = updates.filter((u) => u.localSha !== ZERO_SHA);
  if (nonDeletes.length === 0) {
    return false;
  }
  const head = gitText(["rev-parse", "HEAD"], { cwd: repoRoot });
  if (head.returncode !== 0 || !head.stdout.trim()) {
    throw new RepoError("cannot resolve HEAD for pre-push verification");
  }
  const headSha = head.stdout.trim();
  for (const update of nonDeletes) {
    if (update.localSha !== headSha) {
      throw new RepoError(
        `refusing to push ${update.localRef} (${update.localSha.slice(0, 7)}) while HEAD is ${headSha.slice(0, 7)}; check out the target branch before pushing`,
      );
    }
  }
  return true;
}

export async function runPrePush(
  repoRoot: string,
  stdinRaw?: string,
  verifyFn: typeof runVerify = runVerify,
): Promise<number> {
  const input = stdinRaw ?? readFileSync(0, "utf8");
  const updates = parsePrePushStdin(input);
  if (!checkUpdatesMatchHead(repoRoot, updates)) {
    return 0;
  }
  const bases: string[] = [];
  for (const { localSha, remoteRef, remoteSha } of updates) {
    if (localSha === ZERO_SHA) continue;
    bases.push(remoteSha);
    if (!remoteRef.startsWith(HEADS_PREFIX)) continue;
    const branch = remoteRef.slice(HEADS_PREFIX.length);
    if (branch === "main") continue;
    const problems = checkBranchName(branch);
    if (problems.length) throw new RepoError(problems.join("\n"));
  }
  checkCleanWorkingTree(repoRoot);
  await verifyFn(
    repoRoot,
    bases.every((base) => /^[0-9a-f]{40}$/.test(base) && base !== ZERO_SHA) ? bases : "all",
  );
  return 0;
}
