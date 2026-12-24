import { existsSync, readFileSync } from "node:fs";
import { RepoError } from "./git.ts";

export const ALLOWED_COMMIT_TYPES = new Set([
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
]);

const TYPE_RE = /^[A-Za-z0-9_]+$/;
const SCISSORS_RE = /^# -+ >8 -+$/;

export function checkBranchName(branch: string): string[] {
  const match = /^([^/]+)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.exec(branch);
  if (match && ALLOWED_COMMIT_TYPES.has(match[1])) return [];
  return [
    `invalid branch "${branch}": expected <type>/<topic> with a lowercase ASCII kebab-case topic and type in ${[...ALLOWED_COMMIT_TYPES].join(", ")}`,
  ];
}

function parseTitleHeader(title: string): {
  commitType: string;
  scope: string;
  subject: string;
} | null {
  const colonIdx = title.indexOf(": ");
  if (colonIdx === -1) return null;
  const prefix = title.slice(0, colonIdx);
  const subject = title.slice(colonIdx + 2);
  if (!subject.trim()) return null;

  const bangPrefix = prefix.endsWith("!") ? prefix.slice(0, -1) : prefix;
  const openIdx = bangPrefix.indexOf("(");
  if (openIdx === -1) {
    return TYPE_RE.test(bangPrefix) ? { commitType: bangPrefix, scope: "", subject } : null;
  }

  if (!bangPrefix.endsWith(")")) return null;
  const commitType = bangPrefix.slice(0, openIdx);
  const scope = bangPrefix.slice(openIdx);
  if (scope.slice(1, -1).includes(")") || !TYPE_RE.test(commitType)) {
    return null;
  }
  return { commitType, scope, subject };
}

export function checkTitle(title: string): string[] {
  const parsed = parseTitleHeader(title);
  if (!parsed) {
    return [`"${title}" is not "<type>: <subject>"`];
  }

  const problems: string[] = [];
  if (!ALLOWED_COMMIT_TYPES.has(parsed.commitType)) {
    const allowedList = [...ALLOWED_COMMIT_TYPES].sort().join(", ");
    problems.push(`type "${parsed.commitType}" is not one of ${allowedList}`);
  }
  if (parsed.scope) {
    problems.push(`scope "${parsed.scope}" is not allowed`);
  }
  if (parsed.subject.endsWith(".")) {
    problems.push("the subject ends with a period");
  }
  if (title.length > 100) {
    problems.push(`the title is ${title.length} characters, over 100`);
  }
  return problems;
}

export function checkCommitMsgFile(filePath: string): string[] {
  if (!existsSync(filePath)) {
    throw new RepoError(`commit message file not found: ${filePath}`, 2);
  }
  const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  const kept: string[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    if (SCISSORS_RE.test(rawLine)) break;
    if (rawLine.startsWith("#")) continue;
    kept.push(rawLine);
  }
  while (kept.length > 0 && kept[kept.length - 1]?.trim() === "") {
    kept.pop();
  }
  const firstLine = kept[0] ?? "";
  const problems = checkTitle(firstLine);
  if (kept.length > 1) {
    problems.push("the message has a body or trailers");
  }
  return problems;
}

export function runCommitMsg(args: readonly string[]): number {
  let problems: string[];
  if (args[0] === "--title") {
    if (args.length !== 2) {
      throw new RepoError("usage: commit-msg --title <title>", 2);
    }
    problems = checkTitle(args[1] ?? "");
  } else if (args.length === 1 && args[0]) {
    problems = checkCommitMsgFile(args[0]);
  } else {
    throw new RepoError("specify either --title <title> or <commit-msg-file>", 2);
  }

  for (const problem of problems) {
    process.stderr.write(`error: ${problem}\n`);
  }
  return problems.length > 0 ? 1 : 0;
}
