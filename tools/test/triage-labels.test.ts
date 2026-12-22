import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeTriageLabelPlan } from "../lib/triage-labels.ts";

describe("triage-labels", () => {
  it("removes previous queue labels when a new queue label is applied", () => {
    const plan = computeTriageLabelPlan(
      {
        action: "labeled",
        issueNumber: 1,
        repo: "GFMFA/gfmfa",
        eventState: "open",
        addedLabel: "ready-for-agent",
        eventLabels: new Set(["needs-triage", "ready-for-agent", "non-triage"]),
      },
      {
        state: "open",
        labels: new Set(["needs-triage", "ready-for-agent", "non-triage"]),
      },
    );
    assert.deepEqual(plan, { addLabel: null, removeLabels: ["needs-triage"] });
  });

  it("clears open-queue labels when an issue is closed while preserving non-triage labels", () => {
    const plan = computeTriageLabelPlan(
      {
        action: "closed",
        issueNumber: 2,
        repo: "GFMFA/gfmfa",
        eventState: "closed",
        addedLabel: "",
        eventLabels: new Set(["ready-for-human", "non-triage"]),
      },
      {
        state: "closed",
        labels: new Set(["ready-for-human", "non-triage"]),
      },
    );
    assert.deepEqual(plan, { addLabel: null, removeLabels: ["ready-for-human"] });
  });

  it("restores needs-triage and drops wontfix when an issue is reopened", () => {
    const plan = computeTriageLabelPlan(
      {
        action: "reopened",
        issueNumber: 3,
        repo: "GFMFA/gfmfa",
        eventState: "open",
        addedLabel: "",
        eventLabels: new Set(["wontfix", "non-triage"]),
      },
      {
        state: "open",
        labels: new Set(["wontfix", "non-triage"]),
      },
    );
    assert.deepEqual(plan, { addLabel: "needs-triage", removeLabels: ["wontfix"] });
  });

  it("ignores stale out-of-order labeled events instead of undoing wontfix", () => {
    const plan = computeTriageLabelPlan(
      {
        action: "labeled",
        issueNumber: 4,
        repo: "GFMFA/gfmfa",
        eventState: "open",
        addedLabel: "ready-for-agent",
        eventLabels: new Set(["ready-for-agent"]),
      },
      {
        state: "open",
        labels: new Set(["wontfix"]),
      },
    );
    assert.deepEqual(plan, { addLabel: null, removeLabels: [] });
  });
});
