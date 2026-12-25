import { readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { listWorkspaceEntries, RepoError, type WorkspaceEntry } from "./git.ts";
import { indexMarkdown } from "./markdown.ts";

const INDIVIDUAL_ADR_RE = /(?:^|\/)docs\/adr\/\d{4}-[^/]+\.md$/i;
const ADR_DIR_RE = /(?:^|\/)docs\/adr\//i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return value;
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

function resolveRelativeLink(source: string, url: string) {
  const hash = url.indexOf("#");
  const fragment = hash < 0 ? "" : decode(url.slice(hash + 1));
  const path = decode(url.split(/[?#]/, 1)[0]);
  return { fragment, path, target: path ? resolveWorkspaceTarget(source, path) : source };
}

function resolveWorkspaceTarget(sourceRelPath: string, targetPath: string): string | null {
  const sourceDir = posix.dirname(sourceRelPath);
  const candidate = targetPath.startsWith("/")
    ? posix.normalize(targetPath.slice(1))
    : posix.normalize(sourceDir === "." ? targetPath : `${sourceDir}/${targetPath}`);
  const trimmed = candidate.replace(/\/+$/, "") || ".";
  if (trimmed === ".." || trimmed.startsWith("../")) {
    return null;
  }
  return trimmed;
}

function readDocuments(root: string, workspace: readonly WorkspaceEntry[], violations: string[]) {
  const documents = new Map<string, ReturnType<typeof indexMarkdown>>();

  for (const entry of workspace) {
    const path = entry.relPath.replace(/\\/g, "/");
    if (entry.isBinary || !/\.(?:md|markdown)$/i.test(path)) continue;
    let source: string;
    try {
      source = readFileSync(join(root, path), "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      violations.push(`${path}:1: cannot read file (${message})`);
      continue;
    }
    documents.set(path, indexMarkdown(source));
  }

  return documents;
}

function validateLink(
  path: string,
  line: number,
  url: string,
  documents: ReadonlyMap<string, ReturnType<typeof indexMarkdown>>,
  paths: ReadonlySet<string>,
): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return null;
  const { path: rawPath, target, fragment } = resolveRelativeLink(path, url);
  const location = `${path}:${line}`;
  if (target === null) {
    return `${location}: relative link "${url}" escapes repository root`;
  }
  if (!paths.has(target)) {
    return `${location}: broken relative link "${url}" (target is not a tracked workspace path)`;
  }
  if (fragment && documents.get(target)?.anchors.has(fragment) === false) {
    return `${location}: missing anchor in relative link "${url}"`;
  }
  if (rawPath && target.toLowerCase() === "agents.md" && path !== "AGENTS.md") {
    return `${location}: relative link "${url}" must not point back to AGENTS.md (keep entry pointers downward)`;
  }
  if (rawPath && !ADR_DIR_RE.test(path) && INDIVIDUAL_ADR_RE.test(target)) {
    return `${location}: relative link "${url}" links an individual ADR; link to its docs/adr/ directory instead`;
  }
  return null;
}

export function checkMarkdownLinks(repoRoot: string, entries?: readonly WorkspaceEntry[]): void {
  const root = resolve(repoRoot);
  const workspace = entries ?? listWorkspaceEntries(root);
  const paths = buildWorkspacePathSet(workspace);
  const violations: string[] = [];
  const documents = readDocuments(root, workspace, violations);
  for (const [path, document] of documents) {
    if (path.split("/").includes("dist")) continue;
    for (const { line, url } of document.links) {
      const problem = validateLink(path, line, url, documents, paths);
      if (problem) violations.push(problem);
    }
  }

  if (violations.length > 0) {
    throw new RepoError(`tracked Markdown relative-link check failed:\n${violations.join("\n")}`);
  }
}
