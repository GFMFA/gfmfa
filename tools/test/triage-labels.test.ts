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

  it("drops wontfix on reopen without auto-adding needs-triage so reopened issues enter Bucket 1", () => {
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
    assert.deepEqual(plan, { addLabel: null, removeLabels: ["wontfix"] });

    const lateClosed = computeTriageLabelPlan(
      {
        action: "closed",
        issueNumber: 5,
        repo: "GFMFA/gfmfa",
        eventState: "closed",
        addedLabel: "",
        eventLabels: new Set(["ready-for-agent"]),
      },
      {
        state: "open",
        labels: new Set(["wontfix"]),
      },
    );
    assert.deepEqual(lateClosed, { addLabel: null, removeLabels: [] });
  });

  it("ignores stale out-of-order labeled events on open and closed issues", () => {
    const openPlan = computeTriageLabelPlan(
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
    assert.deepEqual(openPlan, { addLabel: null, removeLabels: [] });

    const closedPlan = computeTriageLabelPlan(
      {
        action: "labeled",
        issueNumber: 6,
        repo: "GFMFA/gfmfa",
        eventState: "open",
        addedLabel: "ready-for-agent",
        eventLabels: new Set(["ready-for-agent"]),
      },
      {
        state: "closed",
        labels: new Set(["needs-triage"]),
      },
    );
    assert.deepEqual(closedPlan, { addLabel: null, removeLabels: [] });
  });
});
