import { readFileSync } from "node:fs";
import { extname, join, posix, resolve } from "node:path";
import { listWorkspaceEntries, RepoError, type WorkspaceEntry } from "./git.ts";

const LEADING_QUOTES_RE = /^[ \t]{0,3}((?:>[ \t]?)*)/;
const OPEN_FENCE_RE =
  /^[ \t]{0,3}((?:>[ \t]?)*)[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE_RE = /^[ \t]{0,3}((?:>[ \t]?)*)[ \t]*(`{3,}|~{3,})[ \t]*$/;
const REF_DEF_RE = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]+)>|(\S+))/;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const MD_ESCAPE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;

interface LinkTarget {
  readonly line: number;
  readonly rawTarget: string;
}

interface FenceState {
  readonly char: string;
  readonly len: number;
  readonly quoteDepth: number;
}

function isDistOutput(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return normalized.startsWith("dist/") || normalized.includes("/dist/");
}

function countQuoteMarkers(prefix: string): number {
  let count = 0;
  for (const ch of prefix) {
    if (ch === ">") count += 1;
  }
  return count;
}

function leadingQuoteDepth(rawLine: string): number {
  const match = LEADING_QUOTES_RE.exec(rawLine);
  return countQuoteMarkers(match?.[1] ?? "");
}

function tryOpenFence(rawLine: string): FenceState | null {
  const match = OPEN_FENCE_RE.exec(rawLine);
  if (!match) return null;
  const quotePrefix = match[1] ?? "";
  const marker = match[2] ?? "";
  const info = match[3] ?? "";
  // CommonMark forbids backticks in backtick-fence info strings.
  if (marker[0] === "`" && info.includes("`")) return null;
  return {
    char: marker[0] ?? "",
    len: marker.length,
    quoteDepth: countQuoteMarkers(quotePrefix),
  };
}

function isClosingFence(rawLine: string, fence: FenceState): boolean {
  const match = CLOSE_FENCE_RE.exec(rawLine);
  if (!match) return false;
  const quotePrefix = match[1] ?? "";
  const marker = match[2] ?? "";
  return (
    countQuoteMarkers(quotePrefix) === fence.quoteDepth &&
    marker[0] === fence.char &&
    marker.length >= fence.len
  );
}

function isIndentedCodeLine(rawLine: string): boolean {
  return rawLine.startsWith("    ") || rawLine.startsWith("\t");
}

function blankPreservingNewlines(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

function findClosingBackticks(text: string, start: number, tickCount: number): number {
  let pos = start;
  while (pos < text.length) {
    if (text[pos] === "\n" && text[pos + 1] === "\n") return -1;
    if (text[pos] !== "`") {
      pos += 1;
      continue;
    }
    let run = 0;
    while (pos + run < text.length && text[pos + run] === "`") {
      run += 1;
    }
    if (run === tickCount) return pos;
    pos += run;
  }
  return -1;
}

function stripInlineCodeOnLine(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "\\" && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (line[i] !== "`") {
      out += line[i];
      i += 1;
      continue;
    }
    let tickCount = 0;
    while (i + tickCount < line.length && line[i + tickCount] === "`") {
      tickCount += 1;
    }
    const closeIdx = findClosingBackticks(line, i + tickCount, tickCount);
    if (closeIdx === -1) {
      out += line.slice(i, i + tickCount);
      i += tickCount;
    } else {
      out += " ".repeat(closeIdx + tickCount - i);
      i = closeIdx + tickCount;
    }
  }
  return out;
}

function stripCommentsOnLine(
  line: string,
  inComment: boolean,
): { text: string; inComment: boolean } {
  let out = "";
  let pos = 0;
  let active = inComment;
  while (pos < line.length) {
    if (active) {
      const end = line.indexOf("-->", pos);
      if (end === -1) return { text: out, inComment: true };
      out += " ".repeat(end + 3 - pos);
      pos = end + 3;
      active = false;
      continue;
    }
    const start = line.indexOf("<!--", pos);
    if (start === -1) {
      out += line.slice(pos);
      break;
    }
    out += line.slice(pos, start);
    pos = start + 4;
    active = true;
  }
  return { text: out, inComment: active };
}

function stripBlocksAndCommentsPreservingLines(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out: string[] = [];
  let activeFence: FenceState | null = null;
  let inIndentedCode = false;
  let inHtmlComment = false;
  let prevWasBlank = true;

  for (const rawLine of lines) {
    if (inHtmlComment) {
      const stripped = stripCommentsOnLine(rawLine, true);
      inHtmlComment = stripped.inComment;
      out.push(stripped.text);
      prevWasBlank = stripped.text.trim() === "";
      continue;
    }

    if (activeFence) {
      if (activeFence.quoteDepth > 0 && leadingQuoteDepth(rawLine) < activeFence.quoteDepth) {
        activeFence = null;
      } else {
        if (isClosingFence(rawLine, activeFence)) {
          activeFence = null;
        }
        out.push("");
        prevWasBlank = false;
        continue;
      }
    }

    const isBlank = rawLine.trim() === "";
    if (inIndentedCode) {
      if (isBlank || isIndentedCodeLine(rawLine)) {
        out.push("");
        prevWasBlank = isBlank;
        continue;
      }
      inIndentedCode = false;
    }

    if (prevWasBlank && !isBlank && isIndentedCodeLine(rawLine)) {
      inIndentedCode = true;
      out.push("");
      prevWasBlank = false;
      continue;
    }

    const opened = tryOpenFence(rawLine);
    if (opened) {
      activeFence = opened;
      out.push("");
      prevWasBlank = false;
      continue;
    }

    const withoutCode = stripInlineCodeOnLine(rawLine);
    const stripped = stripCommentsOnLine(withoutCode, false);
    inHtmlComment = stripped.inComment;
    out.push(stripped.text);
    prevWasBlank = isBlank;
  }

  return out.join("\n");
}

function stripMultilineInlineCode(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (text[i] !== "`") {
      out += text[i];
      i += 1;
      continue;
    }
    let tickCount = 0;
    while (i + tickCount < text.length && text[i + tickCount] === "`") {
      tickCount += 1;
    }
    const closeIdx = findClosingBackticks(text, i + tickCount, tickCount);
    if (closeIdx === -1) {
      out += text.slice(i, i + tickCount);
      i += tickCount;
    } else {
      out += blankPreservingNewlines(text.slice(i, closeIdx + tickCount));
      i = closeIdx + tickCount;
    }
  }
  return out;
}

function skipLinkWhitespace(text: string, start: number): number {
  let i = start;
  while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n")) {
    i += 1;
  }
  return i;
}

function parseAngleDestination(
  text: string,
  start: number,
): { target: string; nextIdx: number } | null {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\n") return null;
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] === ">") {
      const closeParen = text.indexOf(")", i + 1);
      if (closeParen === -1) return null;
      return { target: text.slice(start + 1, i), nextIdx: closeParen + 1 };
    }
    i += 1;
  }
  return null;
}

function parseBareDestination(
  text: string,
  start: number,
): { target: string; nextIdx: number } | null {
  let i = start;
  let depth = 0;
  let targetEnd = -1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      if (depth === 0) {
        return { target: text.slice(start, targetEnd === -1 ? i : targetEnd), nextIdx: i + 1 };
      }
      depth -= 1;
    } else if ((ch === " " || ch === "\t" || ch === "\n") && depth === 0 && targetEnd === -1) {
      targetEnd = i;
    }
    i += 1;
  }
  return null;
}

function parseLinkDestination(
  text: string,
  openParenIdx: number,
): { target: string; nextIdx: number } | null {
  const start = skipLinkWhitespace(text, openParenIdx + 1);
  if (start >= text.length) return null;
  return text[start] === "<"
    ? parseAngleDestination(text, start)
    : parseBareDestination(text, start);
}

function extractRefDefinitions(text: string, out: LinkTarget[]): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? "";
    const match = REF_DEF_RE.exec(line);
    if (match) {
      const rawTarget = match[1] ?? match[2] ?? "";
      if (rawTarget) {
        out.push({ line: idx + 1, rawTarget });
      }
      kept.push("");
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

function countNewlines(text: string, from: number, to: number): number {
  let count = 0;
  for (let i = from; i < to; i += 1) {
    if (text[i] === "\n") count += 1;
  }
  return count;
}

function extractInlineLinks(text: string, out: LinkTarget[]): void {
  let lineNumber = 1;
  let bracketDepth = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      if (text[i + 1] === "\n") lineNumber += 1;
      i += 2;
      continue;
    }
    if (ch === "\n") {
      lineNumber += 1;
      if (text[i + 1] === "\n") bracketDepth = 0;
      i += 1;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
      if (text[i + 1] === "(") {
        const parsed = parseLinkDestination(text, i + 1);
        if (parsed) {
          out.push({ line: lineNumber, rawTarget: parsed.target });
          lineNumber += countNewlines(text, i, parsed.nextIdx);
          i = parsed.nextIdx;
          continue;
        }
      }
    }
    i += 1;
  }
}

function extractMarkdownLinks(markdown: string): LinkTarget[] {
  const withoutBlocks = stripBlocksAndCommentsPreservingLines(markdown);
  const withoutInlineNoise = stripMultilineInlineCode(withoutBlocks);
  const targets: LinkTarget[] = [];
  const bodyWithoutRefs = extractRefDefinitions(withoutInlineNoise, targets);
  extractInlineLinks(bodyWithoutRefs, targets);
  return targets;
}

function normalizeRelativeTarget(rawTarget: string): string | null {
  const trimmed = rawTarget.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//") || SCHEME_RE.test(trimmed)) {
    return null;
  }
  const unescaped = trimmed.replace(MD_ESCAPE_RE, "$1");
  const withoutFragment = unescaped.split("#", 1)[0] ?? "";
  const withoutQuery = withoutFragment.split("?", 1)[0] ?? "";
  if (!withoutQuery) return null;
  try {
    return decodeURIComponent(withoutQuery);
  } catch {
    return withoutQuery;
  }
}

function buildWorkspacePathSet(workspace: readonly WorkspaceEntry[]): Set<string> {
  const paths = new Set<string>(["."]);
  for (const entry of workspace) {
    const rel = entry.relPath.replace(/\\/g, "/");
    paths.add(rel);
    let dir = posix.dirname(rel);
    while (dir && dir !== ".") {
      paths.add(dir);
      dir = posix.dirname(dir);
    }
  }
  return paths;
}

function resolveWorkspaceTarget(sourceRelPath: string, targetPath: string): string | null {
  const sourceDir = posix.dirname(sourceRelPath.replace(/\\/g, "/"));
  const candidate = targetPath.startsWith("/")
    ? posix.normalize(targetPath.slice(1))
    : posix.normalize(sourceDir === "." ? targetPath : `${sourceDir}/${targetPath}`);
  const trimmed = candidate.replace(/\/+$/, "") || ".";
  if (trimmed === ".." || trimmed.startsWith("../")) {
    return null;
  }
  return trimmed;
}

function checkMarkdownFile(
  resolvedRoot: string,
  relPath: string,
  workspacePaths: ReadonlySet<string>,
  violations: string[],
): void {
  const fullPath = join(resolvedRoot, relPath);
  let text: string;
  try {
    text = readFileSync(fullPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    violations.push(`${relPath}:1: cannot read file (${msg})`);
    return;
  }

  for (const link of extractMarkdownLinks(text)) {
    const targetPath = normalizeRelativeTarget(link.rawTarget);
    if (!targetPath) continue;

    const resolvedTarget = resolveWorkspaceTarget(relPath, targetPath);
    if (resolvedTarget === null) {
      violations.push(
        `${relPath}:${link.line}: relative link "${link.rawTarget}" escapes repository root`,
      );
      continue;
    }

    if (!workspacePaths.has(resolvedTarget)) {
      violations.push(
        `${relPath}:${link.line}: broken relative link "${link.rawTarget}" (target is not a tracked workspace path)`,
      );
    }
  }
}

export function checkMarkdownLinks(repoRoot: string, entries?: readonly WorkspaceEntry[]): void {
  const resolvedRoot = resolve(repoRoot);
  const workspace = entries ?? listWorkspaceEntries(resolvedRoot);
  const workspacePaths = buildWorkspacePathSet(workspace);
  const violations: string[] = [];

  for (const entry of workspace) {
    if (entry.isBinary || isDistOutput(entry.relPath)) continue;
    if (extname(entry.relPath).toLowerCase() !== ".md") continue;
    checkMarkdownFile(resolvedRoot, entry.relPath, workspacePaths, violations);
  }

  if (violations.length > 0) {
    throw new RepoError(`tracked Markdown relative-link check failed:\n${violations.join("\n")}`);
  }
}
