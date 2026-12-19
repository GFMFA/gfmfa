import { readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { listWorkspaceEntries, RepoError, type WorkspaceEntry } from "./git.ts";

export const CONTEXT_ENTRY_MAX_BYTES = 4 * 1024;
export const DIGESTION_MAX_BYTES = 32 * 1024;
export const DIGESTION_MAX_LINES = 800;

export interface TextBudget {
  maxBytes: number;
  maxLines: number | null;
}

export function isExcludedFromBudget(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  const fileName = basename(normalized);
  if (
    fileName === "pnpm-lock.yaml" ||
    fileName.endsWith("-lock.json") ||
    extname(fileName).toLowerCase() === ".lock"
  ) {
    return true;
  }
  return normalized.startsWith("dist/") || normalized.includes("/dist/");
}

export function textBudget(relPath: string): TextBudget | null {
  const normalized = relPath.replace(/\\/g, "/");
  if (isExcludedFromBudget(normalized)) {
    return null;
  }
  if (basename(normalized) === "AGENTS.md") {
    return { maxBytes: CONTEXT_ENTRY_MAX_BYTES, maxLines: null };
  }
  return { maxBytes: DIGESTION_MAX_BYTES, maxLines: DIGESTION_MAX_LINES };
}

export function countLinesFromText(text: string): number {
  if (!text) return 0;
  let normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (normalized.endsWith("\n")) {
    normalized = normalized.slice(0, -1);
  }
  if (!normalized) return 1;
  return normalized.split("\n").length;
}

function formatViolation(
  relPath: string,
  actualBytes: number,
  actualLines: number | null,
  budget: TextBudget,
): string | null {
  const exceeded: string[] = [];
  if (actualBytes > budget.maxBytes) {
    exceeded.push(`${actualBytes} bytes (ceiling ${budget.maxBytes})`);
  }
  if (budget.maxLines !== null && actualLines !== null && actualLines > budget.maxLines) {
    exceeded.push(`${actualLines} lines (ceiling ${budget.maxLines})`);
  }
  if (exceeded.length === 0) {
    return null;
  }
  const guidance =
    basename(relPath.replace(/\\/g, "/")) === "AGENTS.md"
      ? "prune non-essential context and move detail behind pointers"
      : "split along a real module seam rather than adding thin pass-throughs";
  return `${relPath}:1: file is ${exceeded.join(", ")}; ${guidance}`;
}

export function checkTextBudgets(repoRoot: string, entries?: readonly WorkspaceEntry[]): void {
  const workspace = entries ?? listWorkspaceEntries(repoRoot);
  const violations: string[] = [];

  for (const entry of workspace) {
    if (entry.isBinary) continue;
    const budget = textBudget(entry.relPath);
    if (!budget) continue;

    const fullPath = join(repoRoot, entry.relPath);
    let raw: Buffer;
    try {
      raw = readFileSync(fullPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      violations.push(`${entry.relPath}:1: cannot read file (${msg})`);
      continue;
    }

    const normalizedText = raw.toString("utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const actualBytes = Buffer.byteLength(normalizedText, "utf8");
    const actualLines = budget.maxLines !== null ? countLinesFromText(normalizedText) : null;
    const violation = formatViolation(entry.relPath, actualBytes, actualLines, budget);
    if (violation) {
      violations.push(violation);
    }
  }

  if (violations.length > 0) {
    throw new RepoError(`owned text budget check failed:\n${violations.join("\n")}`);
  }
}
