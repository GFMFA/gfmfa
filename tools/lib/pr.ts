import { existsSync, readFileSync, statSync } from "node:fs";
import { toString as headingText } from "mdast-util-to-string";
import { SKIP } from "unist-util-visit";
import { checkBranchName, checkTitle } from "./commit-msg.ts";
import { ghJson, isRecord, loadGithubEventPayload, RepoError } from "./git.ts";
import { type MarkdownVisitor, visitMarkdown } from "./markdown.ts";

const MD_ISSUE_LINK_RE =
  /\[[^\]]+\]\((https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[0-9]+)(?:#[^\s)]+)?\)/g;
const ISSUE_REF_RE =
  /(?:^|[^/A-Za-z0-9_])(https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[0-9]+|(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?#[0-9]+)/;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const HTML_HEADERS = ["Accept: application/vnd.github.html+json"] as const;

export interface PrCommandDeps {
  ghJsonFn?: (args: readonly string[], headers?: readonly string[]) => unknown;
}

function stripHtmlComments(text: string): string {
  const cleaned = text.replace(HTML_COMMENT_RE, "");
  const unclosed = cleaned.indexOf("<!--");
  return unclosed === -1 ? cleaned : cleaned.slice(0, unclosed);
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

const BEFORE = "**Before:**";
const AFTER = "**After:**";
const DANGER_LABELS = ["**Door:**", "**Blast Radius:**"];

const SECTION_LABELS = new Map([
  ["## Summary", []],
  ["## Evidence", [BEFORE, AFTER]],
  ["## Merge Danger", DANGER_LABELS],
]);

type MarkdownNode = Parameters<MarkdownVisitor>[0];

function hasContent(node: MarkdownNode): boolean {
  return (
    node.type === "image" ||
    node.type === "imageReference" ||
    ((node.type === "text" || node.type === "code" || node.type === "inlineCode") &&
      !!node.value.trim())
  );
}

interface Field {
  label: string;
  endLine: number;
  filled: boolean;
}

interface Section {
  line: number;
  labels: string[];
  filled: boolean;
  fields: Field[];
}

function readSections(source: string) {
  const lineCount = source.split("\n").length;
  const sections = new Map<string, Section>();
  const duplicates = new Set<string>();
  function startSection(heading: string, line: number) {
    const labels = SECTION_LABELS.get(heading);
    if (!labels) return;
    if (sections.has(heading)) {
      duplicates.add(heading);
      return;
    }
    const section: Section = { line, labels, filled: false, fields: [] };
    sections.set(heading, section);
    return section;
  }

  let section: Section | undefined;
  let field: Field | undefined;
  const itemEnds: number[] = [];

  function markContent(line: number) {
    if (!section) return;
    section.filled = true;
    if (field && line <= field.endLine) field.filled = true;
  }

  let midLineParagraph: MarkdownNode | undefined;

  function fieldLabel(node: MarkdownNode, parent: MarkdownNode | undefined) {
    if (parent?.type !== "paragraph") return;
    const startsLine = midLineParagraph !== parent;
    if (node.type === "text" && !/[^ \t]/.test(node.value)) return;
    const endsLine =
      node.type === "break" || (node.type === "text" && /\n[ \t]*$/.test(node.value));
    midLineParagraph = endsLine ? undefined : parent;
    if (startsLine && node.type === "strong") {
      return source.slice(node.position?.start.offset, node.position?.end.offset);
    }
  }

  visitMarkdown(
    source,
    (node, _, parent) => {
      if (!node.position) return;
      const line = node.position.start.line;
      if (node.type === "heading") field = undefined;
      if (node.type === "heading" && node.depth === 2 && parent?.type === "root") {
        section = startSection(`## ${headingText(node, { includeHtml: false }).trim()}`, line);
        return SKIP;
      }
      if (!section) return;
      while ((itemEnds.at(-1) ?? lineCount) < line) itemEnds.pop();
      if (node.type === "listItem") itemEnds.push(node.position.end.line);
      const label = fieldLabel(node, parent);
      if (label && section.labels.includes(label)) {
        field = { label, filled: false, endLine: itemEnds.at(-1) ?? lineCount };
        section.fields.push(field);
        return SKIP;
      }
      if (hasContent(node)) markContent(line);
    },
    {
      inlineCommentPlaceholders: true,
      onHtmlText(text, line) {
        if (text.trim()) markContent(line);
      },
      onHtmlElement(element, line, parent) {
        if (parent?.type === "paragraph") midLineParagraph = parent;
        if (
          element.tagName === "img" &&
          element.attrs.some(({ name, value }) => name === "src" && value.trim())
        ) {
          markContent(line);
        }
      },
    },
  );
  return { sections, duplicates };
}

function checkEvidence({ fields, filled }: Section): string[] {
  if (!filled) return ['"## Evidence" is empty'];
  if (!fields.length) return [`"## Evidence" needs a "${BEFORE}" and "${AFTER}" pair`];
  let expected = BEFORE;
  for (const { label, filled } of fields) {
    if (label !== expected) return [`"## Evidence" expected "${expected}" before "${label}"`];
    if (!filled) return [`"## Evidence" has an empty "${label}"`];
    expected = label === BEFORE ? AFTER : BEFORE;
  }
  return expected === AFTER ? [`"## Evidence" is missing "${AFTER}"`] : [];
}

export function checkPrBody(body: string): string[] {
  const source = body.replace(/\r\n?/g, "\n");
  const { sections, duplicates } = readSections(source);
  const summary = sections.get("## Summary");
  const evidence = sections.get("## Evidence");
  const danger = sections.get("## Merge Danger");

  const problems = Array.from(duplicates, (heading) => `duplicate "${heading}"`);
  if (!summary) problems.push('missing "## Summary"');
  if (!evidence) problems.push('missing "## Evidence"');
  if (!danger) problems.push('missing "## Merge Danger"');
  if (
    summary &&
    evidence &&
    danger &&
    !(summary.line < evidence.line && evidence.line < danger.line)
  ) {
    problems.push('"## Summary", "## Evidence", and "## Merge Danger" are out of order');
  }
  if (summary) {
    const header = source
      .split("\n")
      .slice(0, summary.line - 1)
      .join("\n");
    for (const line of stripHtmlComments(header).split("\n")) {
      const trimmed = line.trim();
      if (trimmed && countIssueRefs(trimmed) !== 1) {
        problems.push(`header line "${trimmed}" must reference one issue`);
      }
    }
    if (!summary.filled) problems.push('"## Summary" is empty');
  }
  if (evidence) problems.push(...checkEvidence(evidence));
  if (danger) {
    for (const label of DANGER_LABELS) {
      if (!danger.fields.some((field) => field.label === label && field.filled)) {
        problems.push(`"## Merge Danger" is missing "${label}"`);
      }
    }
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

function collectTrustedCommentBodies(rawPages: unknown): string[] {
  if (!Array.isArray(rawPages)) return [];
  const bodies: string[] = [];
  for (const entry of rawPages) {
    if (Array.isArray(entry)) {
      bodies.push(...collectTrustedCommentBodies(entry));
    } else if (
      isRecord(entry) &&
      typeof entry.body_html === "string" &&
      typeof entry.author_association === "string" &&
      TRUSTED_ASSOCIATIONS.has(entry.author_association)
    ) {
      bodies.push(entry.body_html);
    }
  }
  return bodies;
}

function resolveClosingIssueTarget(
  ref: unknown,
  defaultRepo: string,
): { endpoint: string; refLabel: string } | null {
  if (!isRecord(ref)) return null;
  const issueNum = typeof ref.number === "number" ? ref.number : 0;
  if (!issueNum) return null;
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
  const refs =
    isRecord(viewRaw) && Array.isArray(viewRaw.closingIssuesReferences)
      ? viewRaw.closingIssuesReferences
      : [];
  const problems: string[] = [];

  for (const ref of refs) {
    const target = resolveClosingIssueTarget(ref, repo);
    if (!target) continue;
    const issueData = ghJsonFn(["api", target.endpoint], HTML_HEADERS);
    const commentsRaw = ghJsonFn(
      ["api", "--paginate", "--slurp", `${target.endpoint}/comments`],
      HTML_HEADERS,
    );
    const bodyHtml =
      isRecord(issueData) && typeof issueData.body_html === "string" ? issueData.body_html : "";
    const unticked = countUntickedTasks([bodyHtml, ...collectTrustedCommentBodies(commentsRaw)]);
    if (unticked > 0) {
      const noun = unticked === 1 ? "task item is" : "task items are";
      problems.push(`${target.refLabel}: ${unticked} ${noun} not ticked`);
    }
  }
  return problems;
}

function parseLocalPrArgs(argv: readonly string[]): {
  bodyFile: string | null;
  title: string | null;
  branch: string | null;
} {
  let bodyFile: string | null = null;
  let title: string | null = null;
  let branch: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg !== "--body-file" && arg !== "--title" && arg !== "--branch") {
      throw new RepoError(`unknown option for pr: ${arg}`, 2);
    }
    if (i + 1 >= argv.length) {
      throw new RepoError(
        "usage: node tools/repo.ts pr --body-file <file> [--title <title>] [--branch <branch>]",
        2,
      );
    }
    const value = argv[++i];
    if (arg === "--body-file") bodyFile = value;
    else if (arg === "--title") title = value;
    else branch = value;
  }
  return { bodyFile, title, branch };
}

function emitProblems(problems: readonly string[], githubActions: boolean): number {
  const prefix = githubActions ? "::error::" : "error: ";
  for (const problem of problems) {
    process.stderr.write(`${prefix}${problem}\n`);
  }
  return problems.length > 0 ? 1 : 0;
}

function checkPrMetadata({
  branch,
  title,
  body,
}: {
  branch: string | null;
  title: string | null;
  body: string;
}): string[] {
  const problems = branch === null ? [] : checkBranchName(branch);
  if (title !== null) {
    problems.push(...checkTitle(title).map((p) => `title: ${p}`));
  }
  problems.push(...checkPrBody(body));
  return problems;
}

function runLocalPrPreflight(
  bodyFile: string,
  title: string | null,
  branch: string | null,
): number {
  if (!existsSync(bodyFile) || !statSync(bodyFile).isFile()) {
    throw new RepoError("--body-file must point to a readable file", 2);
  }
  const body = readFileSync(bodyFile, "utf8").replace(/^\uFEFF/, "");
  return emitProblems(checkPrMetadata({ branch, title, body }), false);
}

function readPullRequestEvent(event: Record<string, unknown>): {
  repo: string;
  prNumber: number;
  branch: string;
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
  if (!isRecord(prObj.head) || typeof prObj.head.ref !== "string") return null;
  return {
    repo,
    prNumber,
    branch: prObj.head.ref,
    title: typeof prObj.title === "string" ? prObj.title : "",
    body: typeof prObj.body === "string" ? prObj.body : "",
    isDraft,
  };
}

export function runPr(argv: readonly string[] = [], deps: PrCommandDeps = {}): number {
  const { bodyFile, title, branch } = parseLocalPrArgs(argv);
  if (bodyFile !== null) return runLocalPrPreflight(bodyFile, title, branch);
  if (branch !== null) {
    throw new RepoError("--branch requires --body-file", 2);
  }
  if (title !== null) {
    throw new RepoError("--title requires --body-file", 2);
  }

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
