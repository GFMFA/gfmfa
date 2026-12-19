import { readFileSync } from "node:fs";
import { extname, join, posix } from "node:path";
import { listWorkspaceEntries, RepoError, type WorkspaceEntry } from "./git.ts";

const JS_TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["for", "if", "while", "with"]);

interface Token {
  kind: "ident" | "number" | "string" | "punct" | "regex" | "controlClose";
  value: string;
  line: number;
}

interface ScanState {
  src: string;
  pos: number;
  line: number;
  tokens: Token[];
  templateBraces: number[];
  parenIsControl: boolean[];
}

function skipLineComment(state: ScanState): void {
  state.pos += 2;
  while (state.pos < state.src.length && state.src[state.pos] !== "\n") {
    state.pos += 1;
  }
}

function skipBlockComment(state: ScanState): void {
  state.pos += 2;
  while (state.pos < state.src.length) {
    if (state.src[state.pos] === "\n") state.line += 1;
    if (state.src[state.pos] === "*" && state.src[state.pos + 1] === "/") {
      state.pos += 2;
      return;
    }
    state.pos += 1;
  }
}

function canStartRegex(tokens: readonly Token[]): boolean {
  const prev = tokens[tokens.length - 1];
  if (!prev) return true;
  if (prev.kind === "controlClose") return true;
  if (prev.kind === "ident") return REGEX_PRECEDING_KEYWORDS.has(prev.value);
  if (prev.kind === "punct") return prev.value !== ")" && prev.value !== "]";
  return false;
}

function readRegex(state: ScanState): void {
  const startLine = state.line;
  state.pos += 1;
  let inClass = false;
  while (state.pos < state.src.length) {
    const ch = state.src[state.pos] ?? "";
    if (ch === "\n") break;
    if (ch === "\\") {
      state.pos += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      state.pos += 1;
      while (state.pos < state.src.length && /[a-z]/i.test(state.src[state.pos] ?? "")) {
        state.pos += 1;
      }
      state.tokens.push({ kind: "regex", value: "", line: startLine });
      return;
    }
    state.pos += 1;
  }
  state.tokens.push({ kind: "regex", value: "", line: startLine });
}

function readQuotedString(state: ScanState, quote: string): void {
  const startLine = state.line;
  state.pos += 1;
  let value = "";
  while (state.pos < state.src.length) {
    const ch = state.src[state.pos] ?? "";
    if (ch === "\\") {
      if (state.pos + 1 < state.src.length) {
        if (state.src[state.pos + 1] === "\n") state.line += 1;
        value += state.src[state.pos + 1];
        state.pos += 2;
        continue;
      }
      break;
    }
    if (ch === "\n") state.line += 1;
    if (ch === quote) {
      state.pos += 1;
      state.tokens.push({ kind: "string", value, line: startLine });
      return;
    }
    value += ch;
    state.pos += 1;
  }
  state.tokens.push({ kind: "string", value, line: startLine });
}

function readTemplateChunk(state: ScanState, emitStatic: boolean): void {
  const startLine = state.line;
  let value = "";
  while (state.pos < state.src.length) {
    const ch = state.src[state.pos] ?? "";
    if (ch === "\\") {
      if (state.pos + 1 < state.src.length) {
        if (state.src[state.pos + 1] === "\n") state.line += 1;
        value += state.src[state.pos + 1];
        state.pos += 2;
        continue;
      }
      break;
    }
    if (ch === "\n") state.line += 1;
    if (ch === "`") {
      state.pos += 1;
      if (emitStatic) {
        state.tokens.push({ kind: "string", value, line: startLine });
      }
      return;
    }
    if (ch === "$" && state.src[state.pos + 1] === "{") {
      state.pos += 2;
      state.templateBraces.push(0);
      state.tokens.push({ kind: "punct", value: "{", line: state.line });
      return;
    }
    value += ch;
    state.pos += 1;
  }
}

function readIdentifier(state: ScanState): void {
  const start = state.pos;
  while (state.pos < state.src.length && /[A-Za-z0-9_$]/.test(state.src[state.pos] ?? "")) {
    state.pos += 1;
  }
  state.tokens.push({ kind: "ident", value: state.src.slice(start, state.pos), line: state.line });
}

function readNumber(state: ScanState): void {
  const start = state.pos;
  while (state.pos < state.src.length && /[0-9A-Za-z_.]/.test(state.src[state.pos] ?? "")) {
    state.pos += 1;
  }
  state.tokens.push({ kind: "number", value: state.src.slice(start, state.pos), line: state.line });
}

function handlePunct(state: ScanState, ch: string): void {
  if (ch === "(") {
    const prev = state.tokens[state.tokens.length - 1];
    state.parenIsControl.push(prev?.kind === "ident" && CONTROL_PAREN_KEYWORDS.has(prev.value));
    state.tokens.push({ kind: "punct", value: ch, line: state.line });
    state.pos += 1;
    return;
  }
  if (ch === ")") {
    const isControl = state.parenIsControl.pop() ?? false;
    state.tokens.push({ kind: isControl ? "controlClose" : "punct", value: ch, line: state.line });
    state.pos += 1;
    return;
  }
  const depthIdx = state.templateBraces.length - 1;
  if (ch === "{" && depthIdx >= 0) {
    state.templateBraces[depthIdx] = (state.templateBraces[depthIdx] ?? 0) + 1;
  } else if (ch === "}" && depthIdx >= 0) {
    const depth = state.templateBraces[depthIdx] ?? 0;
    if (depth === 0) {
      state.templateBraces.pop();
      state.pos += 1;
      state.tokens.push({ kind: "punct", value: "}", line: state.line });
      readTemplateChunk(state, false);
      return;
    }
    state.templateBraces[depthIdx] = depth - 1;
  }
  state.tokens.push({ kind: "punct", value: ch, line: state.line });
  state.pos += 1;
}

function stepToken(state: ScanState): void {
  const ch = state.src[state.pos] ?? "";
  const next = state.src[state.pos + 1] ?? "";
  if (ch === "\n") {
    state.line += 1;
    state.pos += 1;
    return;
  }
  if (/\s/.test(ch)) {
    state.pos += 1;
    return;
  }
  if (ch === "/" && next === "/") {
    skipLineComment(state);
    return;
  }
  if (ch === "/" && next === "*") {
    skipBlockComment(state);
    return;
  }
  if (ch === "/" && canStartRegex(state.tokens)) {
    readRegex(state);
    return;
  }
  if (ch === "'" || ch === '"') {
    readQuotedString(state, ch);
    return;
  }
  if (ch === "`") {
    state.pos += 1;
    readTemplateChunk(state, true);
    return;
  }
  if (/[0-9]/.test(ch)) {
    readNumber(state);
    return;
  }
  if (/[A-Za-z_$]/.test(ch)) {
    readIdentifier(state);
    return;
  }
  handlePunct(state, ch);
}

function tokenizeJs(src: string): Token[] {
  const state: ScanState = {
    src,
    pos: 0,
    line: 1,
    tokens: [],
    templateBraces: [],
    parenIsControl: [],
  };
  while (state.pos < state.src.length) {
    stepToken(state);
  }
  return state.tokens;
}

export interface SpecifierOccurrence {
  specifier: string;
  line: number;
}

function extractCallSpecifier(tokens: readonly Token[], index: number): SpecifierOccurrence | null {
  const open = tokens[index + 1];
  const arg = tokens[index + 2];
  if (open?.kind === "punct" && open.value === "(" && arg?.kind === "string") {
    return { specifier: arg.value, line: arg.line };
  }
  return null;
}

function matchSpecifierAt(tokens: readonly Token[], index: number): SpecifierOccurrence | null {
  const tok = tokens[index];
  if (tok?.kind !== "ident") return null;

  if (tok.value === "from") {
    const next = tokens[index + 1];
    return next?.kind === "string" ? { specifier: next.value, line: next.line } : null;
  }

  if (tok.value === "import") {
    const next = tokens[index + 1];
    if (next?.kind === "string") {
      return { specifier: next.value, line: next.line };
    }
    return extractCallSpecifier(tokens, index);
  }

  if (tok.value === "require") {
    const prev = tokens[index - 1];
    if (prev?.kind === "punct" && prev.value === ".") return null;
    return extractCallSpecifier(tokens, index);
  }

  return null;
}

export function extractSpecifiers(src: string): SpecifierOccurrence[] {
  const tokens = tokenizeJs(src);
  const found: SpecifierOccurrence[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const occ = matchSpecifierAt(tokens, i);
    if (occ) found.push(occ);
  }

  return found;
}

function ownerScope(relPath: string): { prefix: string; label: string } | null {
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.startsWith("tools/")) {
    return { prefix: "tools/", label: "tools/" };
  }
  if (normalized.startsWith("projects/")) {
    const parts = normalized.split("/");
    if (parts.length >= 3 && parts[1]) {
      return { prefix: `projects/${parts[1]}/`, label: `projects/${parts[1]}` };
    }
  }
  return null;
}

function checkFileBoundaries(repoRoot: string, relPath: string): string[] {
  const scope = ownerScope(relPath);
  if (!scope) return [];
  if (!JS_TS_EXTS.has(extname(relPath).toLowerCase())) return [];

  const src = readFileSync(join(repoRoot, relPath), "utf8");
  const dir = posix.dirname(relPath.replace(/\\/g, "/"));
  const violations: string[] = [];

  for (const occ of extractSpecifiers(src)) {
    if (!occ.specifier.startsWith("./") && !occ.specifier.startsWith("../")) {
      continue;
    }
    const target = posix.normalize(posix.join(dir, occ.specifier));
    if (target.startsWith("..") || !target.startsWith(scope.prefix)) {
      const hint = scope.prefix.startsWith("projects/")
        ? "declare an explicit pnpm workspace dependency instead of reaching across project directories"
        : "keep repo tooling self-contained under tools/";
      violations.push(
        `${relPath}:${occ.line}: relative import "${occ.specifier}" escapes ${scope.label}; ${hint}`,
      );
    }
  }
  return violations;
}

export function checkBoundaries(repoRoot: string, entries?: readonly WorkspaceEntry[]): void {
  const workspace = entries ?? listWorkspaceEntries(repoRoot);
  const violations: string[] = [];

  for (const entry of workspace) {
    if (entry.isBinary) continue;
    violations.push(...checkFileBoundaries(repoRoot, entry.relPath));
  }

  if (violations.length > 0) {
    throw new RepoError(`import boundary check failed:\n${violations.join("\n")}`);
  }
}
