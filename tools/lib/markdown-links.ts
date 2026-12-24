import { readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { listWorkspaceEntries, RepoError, type WorkspaceEntry } from "./git.ts";
import { indexMarkdown } from "./markdown.ts";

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
  return { fragment, target: path ? resolveWorkspaceTarget(source, path) : source };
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
    if (entry.isBinary) continue;
    if (!/\.(?:md|markdown)$/i.test(path)) continue;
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

export function checkMarkdownLinks(repoRoot: string, entries?: readonly WorkspaceEntry[]): void {
  const root = resolve(repoRoot);
  const workspace = entries ?? listWorkspaceEntries(root);
  const paths = buildWorkspacePathSet(workspace);
  const violations: string[] = [];
  const documents = readDocuments(root, workspace, violations);
  for (const [path, document] of documents) {
    if (path.split("/").includes("dist")) continue;
    for (const { line, url } of document.links) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) continue;
      const { target, fragment } = resolveRelativeLink(path, url);
      const location = `${path}:${line}`;
      if (target === null) {
        violations.push(`${location}: relative link "${url}" escapes repository root`);
      } else if (!paths.has(target)) {
        violations.push(
          `${location}: broken relative link "${url}" (target is not a tracked workspace path)`,
        );
      } else if (fragment && documents.get(target)?.anchors.has(fragment) === false) {
        violations.push(`${location}: missing anchor in relative link "${url}"`);
      }
    }
  }

  if (violations.length > 0) {
    throw new RepoError(`tracked Markdown relative-link check failed:\n${violations.join("\n")}`);
  }
}
