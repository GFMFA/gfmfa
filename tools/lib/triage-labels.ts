import { ghJson, isRecord, loadGithubEventPayload, RepoError, runText } from "./git.ts";

export const OPEN_QUEUE_LABELS = [
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "ready-for-human",
] as const;

export const TRIAGE_LABELS: readonly string[] = [...OPEN_QUEUE_LABELS, "wontfix"];

export interface TriageEvent {
  action: string;
  issueNumber: number;
  repo: string;
  eventState: string;
  addedLabel: string;
  eventLabels: Set<string>;
}

export interface LiveIssueState {
  state: string;
  labels: Set<string>;
}

export interface TriageLabelPlan {
  addLabel: string | null;
  removeLabels: string[];
}

function readLabelNames(rawLabels: unknown): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(rawLabels)) return names;
  for (const entry of rawLabels) {
    if (isRecord(entry) && typeof entry.name === "string" && entry.name) {
      names.add(entry.name);
    }
  }
  return names;
}

function planReopenResolution(eventLabels: Set<string>, liveLabels: Set<string>): TriageLabelPlan {
  const removeLabels: string[] = [];
  if (eventLabels.has("wontfix") && liveLabels.has("wontfix")) {
    removeLabels.push("wontfix");
  }
  const staleQueue = OPEN_QUEUE_LABELS.filter((lbl) => eventLabels.has(lbl) && liveLabels.has(lbl));
  if (staleQueue.length > 0) {
    removeLabels.push(...staleQueue);
  }
  return { addLabel: null, removeLabels };
}

export function computeTriageLabelPlan(
  event: TriageEvent,
  liveIssue: LiveIssueState,
): TriageLabelPlan {
  if (event.action === "labeled" && !liveIssue.labels.has(event.addedLabel)) {
    return { addLabel: null, removeLabels: [] };
  }
  if (event.action === "closed") {
    if (liveIssue.state !== "closed") {
      return { addLabel: null, removeLabels: [] };
    }
    return {
      addLabel: null,
      removeLabels: OPEN_QUEUE_LABELS.filter((lbl) => liveIssue.labels.has(lbl)),
    };
  }
  if (liveIssue.state === "closed") {
    return {
      addLabel: null,
      removeLabels: OPEN_QUEUE_LABELS.filter((lbl) => liveIssue.labels.has(lbl)),
    };
  }
  if (liveIssue.state !== "open") {
    return { addLabel: null, removeLabels: [] };
  }

  if (event.action === "labeled") {
    if (event.addedLabel === "wontfix" && event.eventState === "open") {
      return {
        addLabel: null,
        removeLabels: OPEN_QUEUE_LABELS.filter(
          (lbl) => event.eventLabels.has(lbl) && liveIssue.labels.has(lbl),
        ),
      };
    }
    if (OPEN_QUEUE_LABELS.some((lbl) => lbl === event.addedLabel)) {
      return {
        addLabel: null,
        removeLabels: TRIAGE_LABELS.filter(
          (lbl) =>
            lbl !== event.addedLabel && event.eventLabels.has(lbl) && liveIssue.labels.has(lbl),
        ),
      };
    }
    return { addLabel: null, removeLabels: [] };
  }

  if (event.action === "reopened") {
    return planReopenResolution(event.eventLabels, liveIssue.labels);
  }
  return { addLabel: null, removeLabels: [] };
}

function loadEventPayload(): TriageEvent {
  const parsed = loadGithubEventPayload();
  const issue = isRecord(parsed.issue) ? parsed.issue : null;
  const repoObj = isRecord(parsed.repository) ? parsed.repository : null;
  const labelObj = isRecord(parsed.label) ? parsed.label : null;
  const issueNumber = typeof issue?.number === "number" ? issue.number : 0;
  const repo = typeof repoObj?.full_name === "string" ? repoObj.full_name : "";
  if (!issueNumber || !repo) {
    throw new RepoError("event payload is missing issue number or repository name");
  }
  return {
    action: typeof parsed.action === "string" ? parsed.action : "",
    issueNumber,
    repo,
    eventState: typeof issue?.state === "string" ? issue.state : "",
    addedLabel: typeof labelObj?.name === "string" ? labelObj.name : "",
    eventLabels: readLabelNames(issue?.labels),
  };
}

export function runTriageLabels(): number {
  let event: TriageEvent;
  try {
    event = loadEventPayload();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`::error::${msg}\n`);
    return 1;
  }

  if (event.action === "labeled") {
    if (!TRIAGE_LABELS.includes(event.addedLabel)) return 0;
  } else if (event.action !== "closed" && event.action !== "reopened") {
    return 0;
  }

  let liveRaw: Record<string, unknown>;
  try {
    const parsed = ghJson(["api", `repos/${event.repo}/issues/${event.issueNumber}`]);
    if (!isRecord(parsed)) {
      throw new RepoError("gh api returned unexpected payload");
    }
    liveRaw = parsed;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`::error::${msg}\n`);
    return 1;
  }

  const plan = computeTriageLabelPlan(event, {
    state: typeof liveRaw.state === "string" ? liveRaw.state : "",
    labels: readLabelNames(liveRaw.labels),
  });
  if (plan.removeLabels.length === 0 && !plan.addLabel) return 0;

  const cmd = ["issue", "edit", String(event.issueNumber), "--repo", event.repo];
  if (plan.removeLabels.length > 0) {
    cmd.push("--remove-label", plan.removeLabels.join(","));
  }
  if (plan.addLabel) {
    cmd.push("--add-label", plan.addLabel);
  }
  const proc = runText("gh", cmd);
  if (proc.returncode !== 0) {
    process.stderr.write(`::error::${proc.stderr.trim() || "gh issue edit failed"}\n`);
    return 1;
  }
  return 0;
}
