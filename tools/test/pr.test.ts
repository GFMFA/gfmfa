import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { findRepoRoot } from "../lib/git.ts";
import { checkPrBody, runPr } from "../lib/pr.ts";

const VALID_BODY = `Closes #12

## Summary

Add baseline check.

## Evidence

- **Before:** missing check
  **After:** check fails on violation and passes on valid input

## Merge Danger

**Door:** two-way

**Blast Radius:** tooling
`;

describe("pr validation", () => {
  it("accepts a conforming PR body with or without closing issue lines", () => {
    assert.deepEqual(checkPrBody(VALID_BODY), []);
    const noIssueBody = VALID_BODY.replace("Closes #12\n\n", "");
    assert.deepEqual(checkPrBody(noIssueBody), []);
    const multilineCommentHeader = VALID_BODY.replace(
      "Closes #12",
      "Closes #12 <!-- note\nnote -->Closes #13",
    );
    assert.deepEqual(checkPrBody(multilineCommentHeader), []);
    const inlineCodeCommentHeader = VALID_BODY.replace(
      "Closes #12",
      "Closes #12 `<!--`\nRefs #13 --> note",
    );
    assert.deepEqual(checkPrBody(inlineCodeCommentHeader), []);
    const inlineCommentWithFenceHeader = VALID_BODY.replace(
      "Closes #12",
      "Closes #12 <!--\n```\n-->",
    );
    assert.deepEqual(checkPrBody(inlineCommentWithFenceHeader), []);
    assert.ok(
      checkPrBody(VALID_BODY.replace("Closes #12", "`<!--`\n\nCloses #3 and #4")).includes(
        'header line "Closes #3 and #4" must reference one issue',
      ),
    );
    assert.ok(
      checkPrBody(
        VALID_BODY.replace("Closes #12", '<div>Closes #1 <span title="<!--">#2</span></div>'),
      ).some((p) => p.includes("must reference one issue")),
    );
  });

  function withEvidence(evidence: string): string {
    return VALID_BODY.replace(
      /- \*\*Before:[\s\S]*?\n\n## Merge Danger/,
      () => `${evidence}\n\n## Merge Danger`,
    );
  }

  it("accepts comprehension-first Evidence formats: tables, images, videos, code output, and Before/After", () => {
    for (const evidence of [
      "| Before | After |\n| --- | --- |\n| ![before](./before.png) | ![after](./after.png) |",
      "![after](https://example.org/run.png)",
      '<video src="https://github.com/user-attachments/assets/demo.mp4"></video>',
      "```console\npnpm run verify:all\nPASS\n```",
      "- **Before:** failed\n- **After:** passed",
      "Verified with `pnpm run verify:all`.",
    ]) {
      assert.deepEqual(checkPrBody(withEvidence(evidence)), [], evidence);
    }
  });

  it("rejects empty, comment-only, zero-width, non-rendered HTML, and bare scaffold sections", () => {
    for (const empty of [
      "",
      "<!-- TODO -->",
      "\n~~~console\n  \n~~~",
      "\u200B",
      "![]()",
      "![Before]()",
      "![screenshot](   )",
      "<img>",
      '<img src="  ">',
      "<video></video>",
      "<div></div>",
      "<p>   </p>",
      "<p><!-- hidden --></p>",
      "<script>hidden()</script>",
      "<style>p { color: red }</style>",
    ]) {
      assert.match(
        checkPrBody(VALID_BODY.replace("Add baseline check.", empty)).join("\n"),
        /Summary.*empty/,
        empty,
      );
      assert.match(checkPrBody(withEvidence(empty)).join("\n"), /Evidence.*empty/, empty);
    }

    for (const scaffold of [
      "- **Before:** <!-- todo -->\n  **After:** <!-- todo -->",
      "| Before | After |\n| --- | --- |\n| | |",
      "### Before\n\n### After",
    ]) {
      assert.match(checkPrBody(withEvidence(scaffold)).join("\n"), /Evidence.*empty/, scaffold);
    }
  });

  it("ignores headings and fields in fences and comments spanning Markdown blocks", () => {
    for (const [start, end] of [
      ["~~~md", "~~~"],
      ["<div>\n<!--", "-->\n</div>"],
    ]) {
      const hide = (text: string) => [start, "", text, "", end].join("\n");
      for (const heading of ["## Summary", "## Evidence", "## Merge Danger"]) {
        assert.ok(
          checkPrBody(VALID_BODY.replace(heading, hide(heading))).includes(`missing "${heading}"`),
        );
      }
      if (start.includes("<!--")) {
        const hidden = hide("Visible text");
        assert.match(checkPrBody(withEvidence(hidden)).join("\n"), /Evidence.*empty/);
      } else {
        assert.deepEqual(checkPrBody(withEvidence(hide("Visible text"))), []);
      }
      for (const field of ["**Door:** two-way", "**Blast Radius:** tooling"]) {
        assert.match(
          checkPrBody(VALID_BODY.replace(field, hide(field))).join("\n"),
          /Merge Danger/,
        );
      }
    }
  });

  it("rejects duplicate required sections even after a complete decision package", () => {
    for (const heading of ["## Summary", "## Evidence", "## Merge Danger"]) {
      const body = `${VALID_BODY}\n${heading}\n\nExtra.`;
      assert.deepEqual(checkPrBody(body), [`duplicate "${heading}"`]);
    }
  });

  it("matches rendered top-level headings with trailing HTML comments", () => {
    const plainEvidenceBody = withEvidence("Verified with `pnpm run verify:all`.");
    for (const heading of ["## Summary", "## Evidence", "## Merge Danger"]) {
      const annotated = `${heading} <!-- optional -->`;
      assert.deepEqual(checkPrBody(VALID_BODY.replace(heading, annotated)), []);
      assert.deepEqual(checkPrBody(plainEvidenceBody.replace(heading, `  ${heading}`)), []);
      assert.ok(
        checkPrBody(VALID_BODY.replace(heading, `> ${annotated}`)).includes(`missing "${heading}"`),
      );
    }
    assert.ok(
      checkPrBody(
        VALID_BODY.replace("## Evidence", "x <script>\n\n## Evidence\n\nfake\n\n</script>"),
      ).includes('missing "## Evidence"'),
    );
    for (const shifted of [
      "Refs #12 <!--\n\n-->## Summary",
      "<!--\n\n-->## Summary",
      "- ## Summary",
    ]) {
      assert.ok(
        checkPrBody(VALID_BODY.replace("## Summary", shifted)).includes('missing "## Summary"'),
        shifted,
      );
    }
  });

  it("counts visible text and media in raw HTML across all required sections", () => {
    const image = '<img width="800" src="https://example.org/run.png" />';
    const body = withEvidence(`<pre>passing output</pre>\n\n${image}`)
      .replace("Add baseline check.", "<p>Add baseline check.</p>")
      .replace("two-way", "<strong>two-way</strong>");
    assert.deepEqual(checkPrBody(body), []);
  });

  it("requires Merge Danger values on the same line and rejects comments or explanation borrowing", () => {
    for (const value of ["two-way", "tooling"]) {
      assert.match(
        checkPrBody(VALID_BODY.replace(value, "<!-- pending -->")).join("\n"),
        /Merge Danger/,
      );
      assert.match(
        checkPrBody(VALID_BODY.replace(value, "<script>hidden()</script>")).join("\n"),
        /Merge Danger/,
      );
    }
    const withExplanation = VALID_BODY.replace(
      "**Door:** two-way",
      "**Door:** <!-- one-way or two-way -->\n\nOptional explanation here.",
    );
    assert.deepEqual(checkPrBody(withExplanation), ['"## Merge Danger" is missing "**Door:**"']);
    const withFence = VALID_BODY.replace(
      "**Door:** two-way",
      "**Door:** <!-- pending -->\n\n~~~md\n**Door:** two-way\n~~~",
    );
    assert.deepEqual(checkPrBody(withFence), ['"## Merge Danger" is missing "**Door:**"']);
    const withSoftBreak = VALID_BODY.replace("**Door:** two-way", "**Door:**\nnext line");
    assert.deepEqual(checkPrBody(withSoftBreak), ['"## Merge Danger" is missing "**Door:**"']);
    const midSentence = VALID_BODY.replace("**Door:** two-way", "Example: **Door:** two-way");
    assert.deepEqual(checkPrBody(midSentence), ['"## Merge Danger" is missing "**Door:**"']);
  });

  it("rejects missing sections, wrong order, missing Merge Danger fields, and noisy headers", () => {
    assert.match(checkPrBody("## Summary\n\nHi\n").join("\n"), /missing "## Evidence"/);
    const wrongOrder = `## Evidence\n\n## Summary\n\n## Merge Danger\n\n**Door:** two-way\n**Blast Radius:** docs\n`;
    assert.match(checkPrBody(wrongOrder).join("\n"), /out of order/);
    const missingBlast = `## Summary\n\n## Evidence\n\n## Merge Danger\n\n**Door:** two-way\n`;
    assert.match(checkPrBody(missingBlast).join("\n"), /\*\*Blast Radius:\*\*/);
    const badHeader = `Random intro text\n\n${VALID_BODY}`;
    assert.match(checkPrBody(badHeader).join("\n"), /must reference one issue/);

    const repoTemplate = readFileSync(
      join(findRepoRoot(), ".github", "pull_request_template.md"),
      "utf8",
    )
      .replace(/^\*\*Door:\*\*.*$/m, "**Door:** two-way")
      .replace(/^\*\*Blast Radius:\*\*.*$/m, "**Blast Radius:** repo");
    const templateProblems = checkPrBody(repoTemplate).join("\n");
    assert.match(templateProblems, /"## Summary" is empty/);
    assert.match(templateProblems, /"## Evidence" is empty/);
  });

  it("checks local --body-file and optional --title without policing branch names", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-local-"));
    try {
      const file = join(dir, "body.md");
      writeFileSync(file, VALID_BODY);
      const check = (...args: string[]) =>
        spawnSync(process.execPath, ["tools/repo.ts", "pr", "--body-file", file, ...args], {
          encoding: "utf8",
        });
      assert.equal(check().status, 0);
      assert.equal(check("--title", "fix: handle timeout").status, 0);
      const invalid = check("--title", "bad title");
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /error: title:/);
      assert.equal(check("--unknown", "x").status, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts any PR head branch in draft events through the CLI while validating title and body", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-head-"));
    try {
      const eventPath = join(dir, "event.json");
      const check = (ref: string, title = "feat: add tooling check", body = VALID_BODY) => {
        const event = {
          repository: { full_name: "GFMFA/gfmfa" },
          pull_request: {
            number: 6,
            head: { ref },
            base: { ref: "main" },
            title,
            body,
            draft: true,
          },
        };
        writeFileSync(eventPath, JSON.stringify(event));
        return spawnSync(process.execPath, ["tools/repo.ts", "pr"], {
          encoding: "utf8",
          env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
        });
      };
      assert.equal(check("prototype/portal-ui").status, 0);
      assert.equal(check("feat/portal-ui").status, 0);
      const badBody = check("prototype/portal-ui", "feat: add tooling check", withEvidence(""));
      assert.equal(badBody.status, 1);
      assert.match(badBody.stderr, /^::error::.*"## Evidence" is empty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores unticked checkboxes from untrusted comments while enforcing maintainer comments", (t) => {
    const diagnostic = t.mock.method(process.stderr, "write", () => true);
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-comments-"));
    const prevEventPath = process.env.GITHUB_EVENT_PATH;
    try {
      const eventPath = join(dir, "event.json");
      writeFileSync(
        eventPath,
        JSON.stringify({
          repository: { full_name: "GFMFA/gfmfa" },
          pull_request: {
            number: 6,
            title: "feat: harden pr check",
            head: { ref: "feat/pr-check" },
            body: VALID_BODY,
            draft: false,
          },
        }),
      );
      process.env.GITHUB_EVENT_PATH = eventPath;

      const makeGh =
        (authorAssociation: string) =>
        (args: readonly string[]): unknown => {
          if (args[0] === "pr") return { closingIssuesReferences: [{ number: 12 }] };
          if (args[1] === "repos/GFMFA/gfmfa/issues/12") return { body_html: "" };
          return [
            [
              {
                author_association: authorAssociation,
                body_html: '<input type="checkbox" class="task-list-item-checkbox" disabled>',
              },
            ],
          ];
        };

      assert.equal(runPr([], { ghJsonFn: makeGh("NONE") }), 0);
      assert.equal(runPr([], { ghJsonFn: makeGh("MEMBER") }), 1);
      assert.match(String(diagnostic.mock.calls[0].arguments[0]), /#12: 1 task item is not ticked/);
    } finally {
      if (prevEventPath === undefined) {
        delete process.env.GITHUB_EVENT_PATH;
      } else {
        process.env.GITHUB_EVENT_PATH = prevEventPath;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks non-draft PRs with unticked tasks on a closing issue and skips draft PRs", (t) => {
    const diagnostic = t.mock.method(process.stderr, "write", () => true);
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-event-"));
    const prevEventPath = process.env.GITHUB_EVENT_PATH;
    try {
      const eventPath = join(dir, "event.json");
      const checkedAndOther = [
        '<input type="checkbox" class="task-list-item-checkbox" disabled checked>',
        '<input type="checkbox" class="other">',
      ].join("\n");
      let issueBody = checkedAndOther;
      const mockGh = (args: readonly string[]): unknown => {
        if (args[0] === "pr") {
          return { closingIssuesReferences: [{ number: 12 }] };
        }
        if (args[1] === "repos/GFMFA/gfmfa/issues/12") {
          return { body_html: issueBody };
        }
        return [];
      };

      writeFileSync(
        eventPath,
        JSON.stringify({
          repository: { full_name: "GFMFA/gfmfa" },
          pull_request: {
            number: 5,
            title: "feat: add tooling check",
            head: { ref: "feat/pr-check" },
            body: VALID_BODY,
            draft: false,
          },
        }),
      );
      process.env.GITHUB_EVENT_PATH = eventPath;
      assert.equal(runPr([], { ghJsonFn: mockGh }), 0);
      issueBody += '\n<input type="checkbox" class="task-list-item-checkbox" disabled>';
      assert.equal(runPr([], { ghJsonFn: mockGh }), 1);
      assert.match(String(diagnostic.mock.calls[0].arguments[0]), /#12: 1 task item is not ticked/);

      writeFileSync(
        eventPath,
        JSON.stringify({
          repository: { full_name: "GFMFA/gfmfa" },
          pull_request: {
            number: 5,
            title: "feat: add tooling check",
            body: VALID_BODY,
            head: { ref: "feat/pr-check" },
            draft: true,
          },
        }),
      );
      assert.equal(runPr([], { ghJsonFn: mockGh }), 0);
    } finally {
      if (prevEventPath === undefined) {
        delete process.env.GITHUB_EVENT_PATH;
      } else {
        process.env.GITHUB_EVENT_PATH = prevEventPath;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
