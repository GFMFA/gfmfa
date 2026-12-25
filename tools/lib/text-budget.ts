import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { listWorkspaceEntries, RepoError, type WorkspaceEntry } from "./git.ts";

export const CONTEXT_ENTRY_MAX_BYTES = 4 * 1024;
export const DIGESTION_MAX_BYTES = 32 * 1024;
export const DIGESTION_MAX_LINES = 800;

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function hasUtf8Bom(raw: Uint8Array): boolean {
  return raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
}

function hasUtf16Bom(raw: Uint8Array): boolean {
  return (
    raw.length >= 2 &&
    ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff))
  );
}

function readHeaderBytes(fullPath: string): Uint8Array {
  const header = Buffer.alloc(2);
  const fd = openSync(fullPath, "r");
  try {
    const bytesRead = readSync(fd, header, 0, 2, 0);
    return header.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

export interface TextBudget {
  maxBytes: number;
  maxLines: number | null;
}

function isDistOutput(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return normalized.startsWith("dist/") || normalized.includes("/dist/");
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
  return isDistOutput(normalized);
}

export function textBudget(relPath: string): TextBudget | null {
  const normalized = relPath.replace(/\\/g, "/");
  if (isExcludedFromBudget(normalized)) {
    return null;
  }
  if (normalized === "AGENTS.md") {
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
    relPath === "AGENTS.md"
      ? "prune non-essential context and move detail behind pointers"
      : "split along a real module seam rather than adding thin pass-throughs";
  return `${relPath}:1: file is ${exceeded.join(", ")}; ${guidance}`;
}

function checkBinaryEntry(fullPath: string, relPath: string): string | null {
  // Git classifies UTF-16 text files as binary because of NUL bytes; peek the 2-byte BOM header.
  try {
    if (hasUtf16Bom(readHeaderBytes(fullPath))) {
      return `${relPath}:1: contains a UTF-16 BOM; save as BOM-free UTF-8`;
    }
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `${relPath}:1: cannot read file (${msg})`;
  }
}

function checkTextEntry(
  fullPath: string,
  relPath: string,
  budget: TextBudget | null,
): string | null {
  let raw: Buffer;
  try {
    raw = readFileSync(fullPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `${relPath}:1: cannot read file (${msg})`;
  }

  if (hasUtf8Bom(raw)) {
    return `${relPath}:1: contains a UTF-8 BOM; save as BOM-free UTF-8`;
  }
  if (hasUtf16Bom(raw)) {
    return `${relPath}:1: contains a UTF-16 BOM; save as BOM-free UTF-8`;
  }

  let decoded: string;
  try {
    decoded = UTF8_DECODER.decode(raw);
  } catch {
    return `${relPath}:1: contains invalid UTF-8 byte sequences; save as valid BOM-free UTF-8`;
  }

  if (!budget) return null;

  const normalizedText = decoded.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const actualBytes = Buffer.byteLength(normalizedText, "utf8");
  const actualLines = budget.maxLines !== null ? countLinesFromText(normalizedText) : null;
  return formatViolation(relPath, actualBytes, actualLines, budget);
}

export function checkTextBudgets(repoRoot: string, entries?: readonly WorkspaceEntry[]): void {
  const workspace = entries ?? listWorkspaceEntries(repoRoot);
  const violations: string[] = [];

  for (const entry of workspace) {
    const normalized = entry.relPath.replace(/\\/g, "/");
    if (normalized !== "AGENTS.md" && basename(normalized).toLowerCase() === "agents.md") {
      violations.push(
        `${entry.relPath}:1: use exactly AGENTS.md at the repository root; move project guides to projects/<name>/README.md or projects/<name>/docs/`,
      );
      continue;
    }
    if (normalized === "AGENTS.md" && entry.isBinary) {
      violations.push("AGENTS.md:1: expected a text file; save as BOM-free UTF-8");
      continue;
    }
    if (isDistOutput(entry.relPath)) continue;

    const fullPath = join(repoRoot, entry.relPath);
    const violation = entry.isBinary
      ? checkBinaryEntry(fullPath, entry.relPath)
      : checkTextEntry(fullPath, entry.relPath, textBudget(entry.relPath));
    if (violation) {
      violations.push(violation);
    }
  }

  if (violations.length > 0) {
    throw new RepoError(`owned text budget check failed:\n${violations.join("\n")}`);
  }
}
