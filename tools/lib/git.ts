import { type SpawnSyncOptionsWithBufferEncoding, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export class RepoError extends Error {
  readonly exitCode: number;
  readonly reported: boolean;

  constructor(message: string, exitCode = 1, reported = false) {
    super(message);
    this.name = "RepoError";
    this.exitCode = exitCode;
    this.reported = reported;
  }
}

export interface CommandResult {
  returncode: number;
  stdout: string;
  stderr: string;
}

export interface BytesCommandResult {
  returncode: number;
  stdout: Buffer;
  stderr: Buffer;
}

export interface WorkspaceEntry {
  relPath: string;
  isBinary: boolean;
}

const REPO_GIT_ENV_KEYS = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_QUARANTINE_PATH",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_SUPER_PREFIX",
  "GIT_WORK_TREE",
]);

/**
 * Strip repository-binding GIT_* variables (such as hook-injected GIT_DIR)
 * so commands targeting an explicit directory cannot leak into an ambient repo.
 */
export function stripGitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (REPO_GIT_ENV_KEYS.has(upper) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(upper)) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

export function runBytes(
  command: string,
  args: readonly string[],
  options: { cwd?: string; input?: string | Buffer; env?: NodeJS.ProcessEnv } = {},
): BytesCommandResult {
  const spawnOpts: SpawnSyncOptionsWithBufferEncoding = {
    cwd: options.cwd,
    input: options.input,
    env: options.env ?? process.env,
    encoding: "buffer",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  };
  const res = spawnSync(command, [...args], spawnOpts);
  if (res.error) {
    throw new RepoError(`failed to execute ${command}: ${res.error.message}`);
  }
  return {
    returncode: res.status ?? 1,
    stdout: res.stdout ?? Buffer.alloc(0),
    stderr: res.stderr ?? Buffer.alloc(0),
  };
}

export function runText(
  command: string,
  args: readonly string[],
  options: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv } = {},
): CommandResult {
  const res = runBytes(command, args, options);
  return {
    returncode: res.returncode,
    stdout: res.stdout.toString("utf8"),
    stderr: res.stderr.toString("utf8"),
  };
}

export function runTextAsync(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; live?: boolean } = {},
): Promise<CommandResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: options.live ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (err) => {
      rejectPromise(new RepoError(`failed to execute ${command}: ${err.message}`));
    });
    child.on("close", (code) => {
      resolvePromise({
        returncode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

function resolveWindowsPnpm(): { command: string; prefixArgs: string[] } {
  const probe = runText("where.exe", ["pnpm"]);
  if (probe.returncode === 0) {
    const candidates = probe.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const exe = candidates.find((p) => p.toLowerCase().endsWith(".exe"));
    if (exe) {
      return { command: exe, prefixArgs: [] };
    }
    for (const candidate of candidates) {
      const siblingCjs = join(dirname(candidate), "node_modules", "pnpm", "bin", "pnpm.cjs");
      if (existsSync(siblingCjs)) {
        return { command: process.execPath, prefixArgs: [siblingCjs] };
      }
    }
  }
  return { command: "pnpm.exe", prefixArgs: [] };
}

export function runPnpmAsync(
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; live?: boolean } = {},
): Promise<CommandResult> {
  if (process.platform === "win32") {
    const resolved = resolveWindowsPnpm();
    return runTextAsync(resolved.command, [...resolved.prefixArgs, ...args], options);
  }
  return runTextAsync("pnpm", args, options);
}

export interface GitRunOptions {
  cwd?: string;
  input?: string | Buffer;
  cleanQuotepath?: boolean;
  env?: NodeJS.ProcessEnv;
}

export function gitBytes(args: readonly string[], options: GitRunOptions = {}): BytesCommandResult {
  const fullArgs = options.cleanQuotepath ? ["-c", "core.quotepath=false", ...args] : [...args];
  const env = options.env ?? (options.cwd ? stripGitEnv() : process.env);
  return runBytes("git", fullArgs, { cwd: options.cwd, input: options.input, env });
}

export function gitText(args: readonly string[], options: GitRunOptions = {}): CommandResult {
  const res = gitBytes(args, options);
  return {
    returncode: res.returncode,
    stdout: res.stdout.toString("utf8"),
    stderr: res.stderr.toString("utf8"),
  };
}

export function findRepoRoot(start?: string): string {
  const proc = gitText(["rev-parse", "--show-toplevel"], {
    cwd: start ? resolve(start) : process.cwd(),
  });
  if (proc.returncode !== 0 || !proc.stdout.trim()) {
    throw new RepoError("must run inside a Git repository");
  }
  return resolve(proc.stdout.trim());
}

function isReadableRegularFile(fullPath: string): { skip: boolean; unreadable?: string } {
  try {
    const st = lstatSync(fullPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { skip: true };
    }
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return { skip: true };
    }
    return { skip: false, unreadable: fullPath };
  }
  try {
    const fd = openSync(fullPath, "r");
    closeSync(fd);
    return { skip: false };
  } catch {
    return { skip: false, unreadable: fullPath };
  }
}

export function listWorkspaceEntries(repoRoot: string): WorkspaceEntry[] {
  const proc = gitBytes(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--eol"], {
    cwd: repoRoot,
    cleanQuotepath: true,
  });
  if (proc.returncode !== 0) {
    throw new RepoError(`git ls-files failed: ${proc.stderr.toString("utf8").trim()}`);
  }
  const seen = new Set<string>();
  const unreadable: string[] = [];
  const entries: WorkspaceEntry[] = [];

  for (const rawRec of proc.stdout.toString("utf8").split("\0")) {
    if (!rawRec) continue;
    const tabIdx = rawRec.indexOf("\t");
    if (tabIdx === -1) {
      throw new RepoError(`unexpected git ls-files --eol record: ${rawRec}`);
    }
    const flags = rawRec.slice(0, tabIdx);
    const relPath = rawRec.slice(tabIdx + 1).replace(/\\/g, "/");
    if (seen.has(relPath)) continue;
    seen.add(relPath);

    const check = isReadableRegularFile(join(repoRoot, relPath));
    if (check.skip) continue;
    if (check.unreadable) {
      unreadable.push(`unreadable: ${relPath}`);
      continue;
    }

    const eolParts = flags.split(/\s+/);
    const isBinary = eolParts.length >= 2 && eolParts[1] === "w/-text";
    entries.push({ relPath, isBinary });
  }

  if (unreadable.length > 0) {
    throw new RepoError(`these workspace files are unreadable:\n${unreadable.join("\n")}`);
  }
  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return entries;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function loadGithubEventPayload(): Record<string, unknown> {
  const rawPath = process.env.GITHUB_EVENT_PATH?.trim();
  if (!rawPath) {
    throw new RepoError("GITHUB_EVENT_PATH is not set to a readable event payload");
  }
  let rawText: string;
  try {
    rawText = readFileSync(rawPath, "utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new RepoError(`failed to read GITHUB_EVENT_PATH: ${detail}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new RepoError("invalid JSON in GITHUB_EVENT_PATH");
  }
  if (!isRecord(parsed)) {
    throw new RepoError("invalid JSON in GITHUB_EVENT_PATH");
  }
  return parsed;
}

export function ghJson(args: readonly string[], headers: readonly string[] = []): unknown {
  const fullArgs = [...args];
  for (const header of headers) {
    fullArgs.push("-H", header);
  }
  const proc = runText("gh", fullArgs);
  if (proc.returncode !== 0) {
    const detail = proc.stderr.trim() || proc.stdout.trim();
    throw new RepoError(`gh ${args.slice(0, 2).join(" ")} failed: ${detail}`);
  }
  try {
    return JSON.parse(proc.stdout);
  } catch {
    throw new RepoError(`gh ${args.slice(0, 2).join(" ")} returned invalid JSON`);
  }
}
