import { existsSync, readFileSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { listWorkspaceEntries, RepoError, type WorkspaceEntry } from "./git.ts";
import { type IndexedMarkdownDocument, indexMarkdownDocument } from "./markdown.ts";

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const MARKDOWN_EXT_RE = /\.(?:md|markdown)$/i;
const INDIVIDUAL_ADR_RE = /(?:^|\/)docs\/adr\/\d{4}-[^/]+\.md$/i;
const ADR_DIR_RE = /(?:^|\/)docs\/adr\//i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isDistOutput(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return normalized.startsWith("dist/") || normalized.includes("/dist/");
}

function buildWorkspacePathSet(workspace: readonly WorkspaceEntry[]): Set<string> {
  const paths = new Set<string>([".", "./"]);
  for (const entry of workspace) {
    const rel = entry.relPath.replace(/\\/g, "/");
    paths.add(rel);
    let dir = posix.dirname(rel);
    while (dir && dir !== ".") {
      paths.add(dir);
      paths.add(`${dir}/`);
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
  if (candidate === ".." || candidate.startsWith("../")) {
    return null;
  }
  return candidate;
}

function checkRootAgentsEntry(workspace: readonly WorkspaceEntry[], violations: string[]): void {
  for (const entry of workspace) {
    const normalized = entry.relPath.replace(/\\/g, "/");
    if (isDistOutput(normalized)) continue;
    if (normalized !== "AGENTS.md" && basename(normalized).toLowerCase() === "agents.md") {
      violations.push(
        `${entry.relPath}:1: use exactly AGENTS.md at the repository root; move project guides to projects/<name>/README.md or projects/<name>/docs/`,
      );
      continue;
    }
    if (normalized === "AGENTS.md" && entry.isBinary) {
      violations.push("AGENTS.md:1: expected a text file; save as BOM-free UTF-8");
    }
  }
}

function sortedKeys(map: ReadonlyMap<string, unknown> | undefined): string[] {
  return map ? [...map.keys()].sort() : [];
}

function popSccComponent(stack: string[], onStack: Set<string>, root: string): string[] {
  const component: string[] = [];
  while (stack.length > 0) {
    const member = stack.pop();
    if (member === undefined) break;
    onStack.delete(member);
    component.push(member);
    if (member === root) break;
  }
  return component;
}

function findStronglyConnectedComponents(
  adjacency: ReadonlyMap<string, ReadonlyMap<string, number>>,
): string[][] {
  let nextIndex = 0;
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  function strongConnect(node: string): void {
    const nodeIdx = nextIndex++;
    index.set(node, nodeIdx);
    lowlink.set(node, nodeIdx);
    stack.push(node);
    onStack.add(node);

    for (const next of sortedKeys(adjacency.get(node))) {
      if (!index.has(next)) {
        strongConnect(next);
        lowlink.set(node, Math.min(lowlink.get(node) ?? nodeIdx, lowlink.get(next) ?? nodeIdx));
      } else if (onStack.has(next)) {
        lowlink.set(node, Math.min(lowlink.get(node) ?? nodeIdx, index.get(next) ?? nodeIdx));
      }
    }

    if (lowlink.get(node) === nodeIdx) {
      const component = popSccComponent(stack, onStack, node);
      if (component.length > 1) components.push(component.sort());
    }
  }

  for (const node of sortedKeys(adjacency)) {
    if (!index.has(node)) strongConnect(node);
  }
  return components.sort((a, b) => a[0].localeCompare(b[0]));
}

function reconstructCycle(
  start: string,
  end: string,
  parent: ReadonlyMap<string, string>,
): string[] {
  const path = [start];
  let step: string | undefined = end;
  while (step && step !== start) {
    path.push(step);
    step = parent.get(step);
  }
  path.push(start);
  return path.reverse();
}

function shortestWitnessCycle(
  component: readonly string[],
  adjacency: ReadonlyMap<string, ReadonlyMap<string, number>>,
): { path: string[]; line: number } | null {
  const members = new Set(component);
  const start = component[0];
  const startNeighbors = adjacency.get(start);
  if (!startNeighbors) return null;

  const parent = new Map<string, string>();
  const queue: string[] = [];
  for (const next of sortedKeys(startNeighbors)) {
    if (!members.has(next)) continue;
    parent.set(next, start);
    queue.push(next);
  }

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    for (const next of sortedKeys(adjacency.get(current))) {
      if (!members.has(next)) continue;
      if (next === start) {
        const path = reconstructCycle(start, current, parent);
        return { path, line: startNeighbors.get(path[1]) ?? 1 };
      }
      if (!parent.has(next)) {
        parent.set(next, current);
        queue.push(next);
      }
    }
  }
  return null;
}

function validateLink(
  relPath: string,
  line: number,
  url: string,
  documents: ReadonlyMap<string, IndexedMarkdownDocument>,
  workspacePaths: ReadonlySet<string>,
): { violation?: string; edgeTarget?: string } {
  if (SCHEME_RE.test(url) || url.startsWith("//")) return {};
  const hash = url.indexOf("#");
  const path = decode((hash < 0 ? url : url.slice(0, hash)).split("?")[0]);
  const fragment = hash < 0 ? "" : decode(url.slice(hash + 1));
  const target = path ? resolveWorkspaceTarget(relPath, path) : relPath;
  const location = `${relPath}:${line}`;

  if (target === null) {
    return { violation: `${location}: relative link "${url}" escapes repository root` };
  }
  if (!workspacePaths.has(target)) {
    return {
      violation: `${location}: broken relative link "${url}" (target is not a tracked workspace path)`,
    };
  }
  if (fragment && documents.get(target)?.anchors.has(fragment) === false) {
    return { violation: `${location}: missing anchor in relative link "${url}"` };
  }
  if (path && target.toLowerCase() === "agents.md" && relPath !== "AGENTS.md") {
    return {
      violation: `${location}: relative link "${url}" must not point back to AGENTS.md (keep entry pointers downward)`,
    };
  }
  if (path && !ADR_DIR_RE.test(relPath) && INDIVIDUAL_ADR_RE.test(target)) {
    return {
      violation: `${location}: relative link "${url}" links an individual ADR; link to its docs/adr/ directory instead`,
    };
  }
  if (path && target !== relPath && documents.has(target) && !isDistOutput(target)) {
    return { edgeTarget: target };
  }
  return {};
}

function checkDocumentLinks(
  relPath: string,
  documents: ReadonlyMap<string, IndexedMarkdownDocument>,
  workspacePaths: ReadonlySet<string>,
  adjacency: Map<string, Map<string, number>>,
  violations: string[],
): void {
  const edges = new Map<string, number>();
  for (const { url, line } of documents.get(relPath)?.links ?? []) {
    const result = validateLink(relPath, line, url, documents, workspacePaths);
    if (result.violation) {
      violations.push(result.violation);
    } else if (result.edgeTarget && !edges.has(result.edgeTarget)) {
      edges.set(result.edgeTarget, line);
    }
  }
  adjacency.set(relPath, edges);
}

export function checkDocs(repoRoot: string, entries?: readonly WorkspaceEntry[]): void {
  const resolvedRoot = resolve(repoRoot);
  const workspace = entries ?? listWorkspaceEntries(resolvedRoot);
  const workspacePaths = buildWorkspacePathSet(workspace);
  const violations: string[] = [];
  const documents = new Map<string, IndexedMarkdownDocument>();

  checkRootAgentsEntry(workspace, violations);

  for (const entry of workspace) {
    if (entry.isBinary) continue;
    const relPath = entry.relPath.replace(/\\/g, "/");
    if (!MARKDOWN_EXT_RE.test(relPath)) continue;
    const fullPath = join(resolvedRoot, relPath);
    if (isDistOutput(relPath) && !existsSync(fullPath)) continue;
    let source: string;
    try {
      source = readFileSync(fullPath, "utf8");
    } catch (err) {
      if (isDistOutput(relPath)) continue;
      const msg = err instanceof Error ? err.message : String(err);
      violations.push(`${relPath}:1: cannot read file (${msg})`);
      continue;
    }
    documents.set(relPath, indexMarkdownDocument(source));
  }

  const adjacency = new Map<string, Map<string, number>>();
  for (const relPath of documents.keys()) {
    if (isDistOutput(relPath)) continue;
    checkDocumentLinks(relPath, documents, workspacePaths, adjacency, violations);
  }

  for (const component of findStronglyConnectedComponents(adjacency)) {
    const witness = shortestWitnessCycle(component, adjacency);
    if (witness) {
      violations.push(
        `${witness.path[0]}:${witness.line}: relative-link cycle "${witness.path.join(" -> ")}" (keep documentation pointers strictly downward)`,
      );
    }
  }

  if (violations.length > 0) {
    throw new RepoError(`documentation architecture check failed:\n${violations.join("\n")}`);
  }
}
