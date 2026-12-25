import { existsSync, readFileSync, statSync } from "node:fs";
import type { Heading, Nodes } from "mdast";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";
import { checkTitle } from "./commit-msg.ts";
import { ghJson, isRecord, loadGithubEventPayload, RepoError } from "./git.ts";
import {
  headingText,
  type MarkdownNodeEntry,
  markdownDocument,
  stripHtmlComments,
} from "./markdown.ts";

const MD_ISSUE_LINK_RE =
  /\[[^\]]+\]\((https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[0-9]+)(?:#[^\s)]+)?\)/g;
const ISSUE_REF_RE =
  /(?:^|[^/A-Za-z0-9_])(https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[0-9]+|(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?#[0-9]+)/;
const EVIDENCE_SCAFFOLD_LABELS = new Set(["Before:", "After:"]);
const EVIDENCE_SCAFFOLD_HEADINGS = new Set(["before", "after"]);
const MERGE_DANGER_LABELS = ["Door:", "Blast Radius:"] as const;
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const HTML_HEADERS = ["Accept: application/vnd.github.html+json"] as const;

export interface PrCommandDeps {
  ghJsonFn?: (args: readonly string[], headers?: readonly string[]) => unknown;
}

function countIssueRefs(line: string): number {
  let remaining = line.replace(MD_ISSUE_LINK_RE, "$1");
  let count = 0;
  while (remaining) {
    const match = ISSUE_REF_RE.exec(remaining);
    if (!match) break;
    count += 1;
    remaining = remaining.slice(match.index + match[0].length);
  }
  return count;
}

function isTopLevelSection(
  entry: MarkdownNodeEntry,
  rawLines: readonly string[],
): entry is {
  readonly node: Heading;
  readonly parent: Nodes;
} {
  const { node, parent } = entry;
  if (node.type !== "heading" || node.depth !== 2 || parent?.type !== "root") return false;
  const lineIdx = (node.position?.start.line ?? 1) - 1;
  const column = (node.position?.start.column ?? 1) - 1;
  const rawLine = rawLines[lineIdx] ?? "";
  return !/\S/.test(rawLine.slice(0, column));
}

function unclosedRawTextTag(html: string): RegExp | null {
  let pending: RegExp | null = null;
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  const stack = [...fragment.childNodes];
  for (const node of stack) {
    if (!("tagName" in node)) continue;
    if (
      (node.tagName === "script" || node.tagName === "style") &&
      !node.sourceCodeLocation?.endTag
    ) {
      pending = node.tagName === "script" ? /<\/script\s*>/i : /<\/style\s*>/i;
    }
    stack.push(...node.childNodes);
  }
  return pending;
}

function filterVisibleEntries(entries: readonly MarkdownNodeEntry[]): MarkdownNodeEntry[] {
  const visible: MarkdownNodeEntry[] = [];
  let hiddenUntil: RegExp | null = null;
  for (const entry of entries) {
    const { node, parent } = entry;
    if (hiddenUntil) {
      if (node.type === "html" && hiddenUntil.test(node.value)) {
        const rest: string = node.value.replace(
          new RegExp(`^[\\s\\S]*?${hiddenUntil.source}`, "i"),
          "",
        );
        hiddenUntil = rest ? unclosedRawTextTag(rest) : null;
        if (rest && parseFragment(rest).childNodes.some(htmlContent)) {
          visible.push({ node: { ...node, value: rest }, parent });
        }
      }
      continue;
    }
    if (node.type === "html") {
      hiddenUntil = unclosedRawTextTag(node.value);
    }
    visible.push(entry);
  }
  return visible;
}

function sliceSection(
  entries: readonly MarkdownNodeEntry[],
  index: number,
  rawLines: readonly string[],
): MarkdownNodeEntry[] {
  const heading = entries[index].node;
  const end = entries.findIndex((entry, i) => i > index && isTopLevelSection(entry, rawLines));
  return entries
    .slice(index + 1, end < 0 ? undefined : end)
    .filter(({ node }) => (node.position?.start.line ?? 0) > (heading.position?.end.line ?? 0));
}

function hasText(value: string): boolean {
  return /[^\s\u200B]/.test(value);
}

function hasContent(node: Nodes, sameLineOnly = false): boolean {
  switch (node.type) {
    case "text":
      return hasText(sameLineOnly ? node.value.split("\n", 1)[0] : node.value);
    case "inlineCode":
    case "code":
      return hasText(node.value);
    case "image":
      return hasText(node.url);
    case "imageReference":
      return hasText(node.identifier);
    case "html":
      return parseFragment(node.value).childNodes.some(htmlContent);
    default:
      return false;
  }
}

function htmlContent(node: DefaultTreeAdapterTypes.ChildNode): boolean {
  if ("value" in node) return hasText(node.value);
  if (!("tagName" in node)) return false;
  if (node.tagName === "script" || node.tagName === "style") return false;
  if (node.tagName === "img" || node.tagName === "video" || node.tagName === "source") {
    if (node.attrs.some((attr) => attr.name === "src" && hasText(attr.value))) return true;
  }
  return node.childNodes.some(htmlContent);
}

function startsPhysicalLine(node: Nodes, maskedLines: readonly string[]): boolean {
  const startLine = (node.position?.start.line ?? 1) - 1;
  const startCol = (node.position?.start.column ?? 1) - 1;
  return !/\S/.test((maskedLines[startLine] ?? "").slice(0, startCol));
}

function fields(
  entries: Iterable<MarkdownNodeEntry>,
  labels: readonly string[],
  maskedLines: readonly string[],
) {
  const result: { label: string; filled: boolean }[] = [];
  let labelText: Nodes | undefined;
  let fieldLine = -1;
  for (const { node, parent } of entries) {
    if (node === labelText) continue;
    if (
      parent?.type === "paragraph" &&
      node.type === "strong" &&
      node.children.length === 1 &&
      startsPhysicalLine(node, maskedLines)
    ) {
      const child = node.children[0];
      if (child.type === "text" && labels.includes(child.value)) {
        labelText = child;
        fieldLine = node.position?.end.line ?? -1;
        result.push({ label: child.value, filled: false });
        continue;
      }
    }
    const current = result.at(-1);
    if (current && (node.position?.start.line ?? -1) === fieldLine && hasContent(node, true)) {
      current.filled = true;
    }
  }
  return result;
}

function collectSubtreeNodes(root: Nodes, out: Set<Nodes>): void {
  out.add(root);
  if ("children" in root) {
    for (const child of root.children) collectSubtreeNodes(child, out);
  }
}

function checkEvidenceSection(entries: readonly MarkdownNodeEntry[]): string[] {
  const ignored = new Set<Nodes>();
  for (const { node } of entries) {
    if (node.type === "strong" && node.children.length === 1) {
      const child = node.children[0];
      if (child.type === "text" && EVIDENCE_SCAFFOLD_LABELS.has(child.value)) {
        ignored.add(child);
      }
    } else if (
      node.type === "heading" &&
      EVIDENCE_SCAFFOLD_HEADINGS.has(headingText(node).toLowerCase())
    ) {
      collectSubtreeNodes(node, ignored);
    } else if (node.type === "table" && node.children.length > 0) {
      const headerRow = node.children[0];
      if (headerRow) collectSubtreeNodes(headerRow, ignored);
    }
  }
  if (!entries.some(({ node }) => !ignored.has(node) && hasContent(node))) {
    return ['"## Evidence" is empty'];
  }
  return [];
}

function checkMergeDangerSection(
  entries: readonly MarkdownNodeEntry[],
  maskedLines: readonly string[],
): string[] {
  const found = fields(entries, MERGE_DANGER_LABELS, maskedLines);
  const problems: string[] = [];
  for (const label of MERGE_DANGER_LABELS) {
    if (!found.some((entry) => entry.label === label && entry.filled)) {
      problems.push(`"## Merge Danger" is missing "**${label}**"`);
    }
  }
  return problems;
}

export function checkPrBody(body: string): string[] {
  const normalized = body.replace(/\r\n?/g, "\n");
  const rawLines = normalized.split("\n");
  const document = markdownDocument(normalized);
  const { source } = document;
  const maskedLines = source.split("\n");
  const entries = filterVisibleEntries(document.entries);
  const problems: string[] = [];
  const headings = entries.map((entry) =>
    isTopLevelSection(entry, rawLines) ? headingText(entry.node) : undefined,
  );
  function requiredHeading(name: string): number {
    const index = headings.indexOf(name);
    if (index === -1) problems.push(`missing "## ${name}"`);
    else if (headings.lastIndexOf(name) !== index) problems.push(`duplicate "## ${name}"`);
    return index;
  }
  const summaryIdx = requiredHeading("Summary");
  const evidenceIdx = requiredHeading("Evidence");
  const mergeDangerIdx = requiredHeading("Merge Danger");
  if (
    summaryIdx !== -1 &&
    evidenceIdx !== -1 &&
    mergeDangerIdx !== -1 &&
    !(summaryIdx < evidenceIdx && evidenceIdx < mergeDangerIdx)
  ) {
    problems.push('"## Summary", "## Evidence", and "## Merge Danger" are out of order');
  }

  if (summaryIdx !== -1) {
    let header = source.slice(0, entries[summaryIdx].node.position?.start.offset);
    for (const { node } of entries.slice(0, summaryIdx).reverse()) {
      if (node.type !== "html" || !node.position) continue;
      const { start, end } = node.position;
      header =
        header.slice(0, start.offset) + stripHtmlComments(node.value) + header.slice(end.offset);
    }
    for (const line of header.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && countIssueRefs(trimmed) !== 1) {
        problems.push(`header line "${trimmed}" must reference one issue`);
      }
    }
    if (!sliceSection(entries, summaryIdx, rawLines).some(({ node }) => hasContent(node))) {
      problems.push('"## Summary" is empty');
    }
  }
  if (evidenceIdx !== -1) {
    problems.push(...checkEvidenceSection(sliceSection(entries, evidenceIdx, rawLines)));
  }
  if (mergeDangerIdx !== -1) {
    problems.push(
      ...checkMergeDangerSection(sliceSection(entries, mergeDangerIdx, rawLines), maskedLines),
    );
  }
  return problems;
}

function readTagAttributes(tagContent: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attrRe = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+)))?/g;
  let match = attrRe.exec(tagContent);
  while (match !== null) {
    const name = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(name, val);
    match = attrRe.exec(tagContent);
  }
  return attrs;
}

export function countUntickedTasks(htmlFragments: readonly string[]): number {
  let unticked = 0;
  for (const fragment of htmlFragments) {
    if (!fragment) continue;
    const inputRe = /<input\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
    let match = inputRe.exec(fragment);
    while (match !== null) {
      const attrs = readTagAttributes(match[1]);
      const classList = (attrs.get("class") ?? "").split(/\s+/);
      if (classList.includes("task-list-item-checkbox") && !attrs.has("checked")) {
        unticked += 1;
      }
      match = inputRe.exec(fragment);
    }
  }
  return unticked;
}

function collectTrustedCommentBodies(rawPages: unknown, refLabel: string): string[] {
  if (!Array.isArray(rawPages)) {
    throw new RepoError(`${refLabel}: unexpected comments payload from GitHub API`);
  }
  const bodies: string[] = [];
  for (const entry of rawPages) {
    if (Array.isArray(entry)) {
      bodies.push(...collectTrustedCommentBodies(entry, refLabel));
    } else if (isRecord(entry)) {
      const assoc = entry.author_association;
      if (typeof assoc === "string" && TRUSTED_ASSOCIATIONS.has(assoc)) {
        if (typeof entry.body_html !== "string") {
          throw new RepoError(`${refLabel}: trusted comment is missing body_html`);
        }
        bodies.push(entry.body_html);
      }
    } else {
      throw new RepoError(`${refLabel}: malformed comment entry in GitHub API response`);
    }
  }
  return bodies;
}

function resolveClosingIssueTarget(
  ref: unknown,
  defaultRepo: string,
): { endpoint: string; refLabel: string } {
  if (!isRecord(ref)) {
    throw new RepoError("gh pr view returned a malformed closing issue reference");
  }
  const issueNum = typeof ref.number === "number" && Number.isInteger(ref.number) ? ref.number : 0;
  if (issueNum <= 0) {
    throw new RepoError("gh pr view returned a closing issue reference without a valid number");
  }
  const refRepo = isRecord(ref.repository) ? ref.repository : null;
  const owner = refRepo && isRecord(refRepo.owner) ? refRepo.owner : null;
  const ownerLogin = typeof owner?.login === "string" ? owner.login : "";
  const repoName = typeof refRepo?.name === "string" ? refRepo.name : "";
  const issueRepo = ownerLogin && repoName ? `${ownerLogin}/${repoName}` : defaultRepo;
  const refLabel = issueRepo === defaultRepo ? `#${issueNum}` : `${issueRepo}#${issueNum}`;
  return { endpoint: `repos/${issueRepo}/issues/${issueNum}`, refLabel };
}

function checkClosingIssuesTasks(
  repo: string,
  prNumber: number,
  ghJsonFn: (args: readonly string[], headers?: readonly string[]) => unknown,
): string[] {
  const viewRaw = ghJsonFn([
    "pr",
    "view",
    String(prNumber),
    "--repo",
    repo,
    "--json",
    "closingIssuesReferences",
  ]);
  if (!isRecord(viewRaw) || !Array.isArray(viewRaw.closingIssuesReferences)) {
    throw new RepoError("gh pr view returned an unexpected closingIssuesReferences payload");
  }
  const problems: string[] = [];

  for (const ref of viewRaw.closingIssuesReferences) {
    const target = resolveClosingIssueTarget(ref, repo);
    const issueData = ghJsonFn(["api", target.endpoint], HTML_HEADERS);
    if (!isRecord(issueData) || typeof issueData.body_html !== "string") {
      throw new RepoError(`${target.refLabel}: GitHub issue response is missing body_html`);
    }
    const commentsRaw = ghJsonFn(
      ["api", "--paginate", "--slurp", `${target.endpoint}/comments`],
      HTML_HEADERS,
    );
    const unticked = countUntickedTasks([
      issueData.body_html,
      ...collectTrustedCommentBodies(commentsRaw, target.refLabel),
    ]);
    if (unticked > 0) {
      const noun = unticked === 1 ? "task item is" : "task items are";
      problems.push(`${target.refLabel}: ${unticked} ${noun} not ticked`);
    }
  }
  return problems;
}

interface PrMetadata {
  title: string | null;
  body: string;
}

function parseLocalPrArgs(argv: readonly string[]): PrMetadata | null {
  if (!argv.length) return null;
  let bodyFile: string | null = null;
  let title: string | null = null;
  for (let i = 0; i < argv.length; i += 2) {
    const arg = argv[i];
    if (arg !== "--body-file" && arg !== "--title") {
      throw new RepoError(`unknown option for pr: ${arg}`, 2);
    }
    const value = argv[i + 1];
    if (value === undefined) {
      throw new RepoError("usage: node tools/repo.ts pr --body-file <file> [--title <title>]", 2);
    }
    if (arg === "--body-file") bodyFile = value;
    else title = value;
  }
  if (bodyFile === null) throw new RepoError(`${argv[0]} requires --body-file`, 2);
  if (!existsSync(bodyFile) || !statSync(bodyFile).isFile()) {
    throw new RepoError("--body-file must point to a readable file", 2);
  }
  return { title, body: readFileSync(bodyFile, "utf8").replace(/^\uFEFF/, "") };
}

function emitProblems(problems: readonly string[], githubActions: boolean): number {
  const prefix = githubActions ? "::error::" : "error: ";
  for (const problem of problems) {
    process.stderr.write(`${prefix}${problem}\n`);
  }
  return problems.length > 0 ? 1 : 0;
}

function checkPrMetadata({ title, body }: PrMetadata): string[] {
  const problems: string[] = [];
  if (title !== null) problems.push(...checkTitle(title).map((p) => `title: ${p}`));
  return [...problems, ...checkPrBody(body)];
}

function readPullRequestEvent(event: Record<string, unknown>): {
  repo: string;
  prNumber: number;
  title: string;
  body: string;
  isDraft: boolean;
} | null {
  const prObj = isRecord(event.pull_request) ? event.pull_request : null;
  const repoObj = isRecord(event.repository) ? event.repository : null;
  const prNumber = typeof prObj?.number === "number" ? prObj.number : 0;
  const repo = typeof repoObj?.full_name === "string" ? repoObj.full_name : "";
  const isDraft = typeof prObj?.draft === "boolean" ? prObj.draft : null;
  if (!prObj || !repoObj || prNumber <= 0 || !repo || isDraft === null) return null;
  return {
    repo,
    prNumber,
    title: typeof prObj.title === "string" ? prObj.title : "",
    body: typeof prObj.body === "string" ? prObj.body : "",
    isDraft,
  };
}

export function runPr(argv: readonly string[] = [], deps: PrCommandDeps = {}): number {
  const local = parseLocalPrArgs(argv);
  if (local) return emitProblems(checkPrMetadata(local), false);

  let event: Record<string, unknown>;
  try {
    event = loadGithubEventPayload();
  } catch (err) {
    return emitProblems([err instanceof Error ? err.message : String(err)], true);
  }

  const pr = readPullRequestEvent(event);
  if (!pr) {
    return emitProblems(["GITHUB_EVENT_PATH is missing required pull_request fields"], true);
  }

  const problems = checkPrMetadata(pr);

  if (!pr.isDraft) {
    try {
      const ghJsonFn = deps.ghJsonFn ?? ghJson;
      problems.push(...checkClosingIssuesTasks(pr.repo, pr.prNumber, ghJsonFn));
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
      return emitProblems(problems, true);
    }
  }
  return emitProblems(problems, true);
}
