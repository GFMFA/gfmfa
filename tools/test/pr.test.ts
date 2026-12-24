import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { findRepoRoot } from "../lib/git.ts";
import { checkPrBody, countUntickedTasks, runPr } from "../lib/pr.ts";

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
  });

  function withEvidence(evidence: string): string {
    return VALID_BODY.replace(
      /- \*\*Before:[\s\S]*?\n\n## Merge Danger/,
      () => `${evidence}\n\n## Merge Danger`,
    );
  }

  it("requires Before and After in alternating pairs", () => {
    const before = "**Before:** failed";
    const after = "**After:** passed";
    const pair = [before, after];
    assert.deepEqual(checkPrBody(withEvidence(pair.join("\n\n"))), []);
    assert.deepEqual(
      checkPrBody(withEvidence([...pair, ...pair].map((line) => `- ${line}`).join("\n"))),
      [],
    );
    for (const lines of [
      [before],
      [after],
      [before, before, after, after],
      [after, before],
      [...pair, before],
      ["Testing finished."],
    ]) {
      const evidence = lines.join("\n");
      assert.match(checkPrBody(withEvidence(evidence)).join("\n"), /Evidence/, evidence);
    }
  });

  it("rejects empty fields even alongside a complete pair", () => {
    const pair = "**Before:** failed\n**After:** passed";
    for (const empty of ["", "<!-- TODO -->", "\n~~~console\n  \n~~~"]) {
      for (const label of ["Before", "After"]) {
        const incomplete = pair.replace(label === "Before" ? "failed" : "passed", empty);
        assert.match(
          checkPrBody(withEvidence(`${pair}\n\n${incomplete}`)).join("\n"),
          new RegExp(label),
        );
      }
      assert.match(
        checkPrBody(VALID_BODY.replace("Add baseline check.", empty)).join("\n"),
        /Summary/,
      );
    }
  });

  it("accepts screenshots, multiline prose and literal console output without interpreting it", () => {
    const image = "![after](https://example.org/run.png)";
    const evidence = [
      "- **Before:**",
      "  ~~~console",
      "  <!--",
      "  ## Merge Danger",
      "  **After:** fake",
      "  ~~~",
      "  **After:**",
      `  ${image}`,
      "- **Before:**",
      "  failed on",
      "  the first run",
      "  **After:** passed",
    ].join("\n");
    assert.deepEqual(checkPrBody(withEvidence(evidence).replace("Add baseline check.", image)), []);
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
      const hidden = hide("**Before:** failed\n\n**After:** passed");
      assert.match(checkPrBody(withEvidence(hidden)).join("\n"), /Evidence/);
      for (const field of ["**Door:** two-way", "**Blast Radius:** tooling"]) {
        assert.match(
          checkPrBody(VALID_BODY.replace(field, hide(field))).join("\n"),
          /Merge Danger/,
        );
      }
    }
  });

  it("reports an unpaired Before in local and Actions CLI formats", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-cli-"));
    try {
      const file = join(dir, "body.md");
      const event = join(dir, "event.json");
      const body = withEvidence("**Before:** mentions **After:** in prose");
      const run = (...args: string[]) =>
        spawnSync(process.execPath, [join(findRepoRoot(), "tools/repo.ts"), "pr", ...args], {
          encoding: "utf8",
          env: { ...process.env, GITHUB_EVENT_PATH: event },
          timeout: 10000,
        });
      writeFileSync(file, VALID_BODY);
      assert.equal(run("--body-file", file).status, 0);
      writeFileSync(file, body);
      writeFileSync(
        event,
        JSON.stringify({
          repository: { full_name: "GFMFA/gfmfa" },
          pull_request: {
            number: 5,
            head: { ref: "feat/pr-evidence-pairing" },
            title: "feat: add tooling check",
            body,
            draft: true,
          },
        }),
      );
      const local = run("--body-file", file);
      const actions = run();
      assert.equal(local.status, 1);
      assert.equal(actions.status, 1);
      assert.match(local.stderr, /^error: .*Evidence.*After/);
      assert.match(actions.stderr, /^::error::.*Evidence.*After/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not fill fields from an inline comment that spans paragraphs", () => {
    const evidence = "**Before:** failed <!-- example\n\n**After:** passed\n\n-->";
    assert.match(checkPrBody(withEvidence(evidence)).join("\n"), /After/);
    for (const value of ["two-way", "tooling"]) {
      const body = VALID_BODY.replace(value, "<!-- pending -->");
      assert.match(checkPrBody(body).join("\n"), /Merge Danger/);
    }
  });

  it("does not borrow content from a new heading or sibling list item", () => {
    for (const evidence of [
      "**Before:** failed\n**After:**\n\n### Notes",
      "- **Before:** failed\n- **After:**\n- unrelated note",
      "- **Before:** failed\n- > **After:**\n- unrelated note",
    ]) {
      assert.match(checkPrBody(withEvidence(evidence)).join("\n"), /After/);
    }
  });

  it("rejects duplicate required sections even after a complete decision package", () => {
    for (const heading of ["## Summary", "## Evidence", "## Merge Danger"]) {
      const body = `${VALID_BODY}\n${heading}\n\n**Before:**`;
      assert.deepEqual(checkPrBody(body), [`duplicate "${heading}"`]);
    }
  });

  it("recognizes soft and hard line breaks between blockquoted fields", () => {
    for (const separator of ["\n> ", "  \n> ", " <!-- optional -->\n> ", " <!--\n>\n> --> "]) {
      const evidence = `> **Before:** failed${separator}**After:** passed`;
      assert.deepEqual(checkPrBody(withEvidence(evidence)), []);
      assert.match(
        checkPrBody(withEvidence(evidence.replace(" failed", ""))).join("\n"),
        /empty .*Before/,
      );
    }
  });

  it("matches rendered top-level headings with trailing HTML comments", () => {
    for (const heading of ["## Summary", "## Evidence", "## Merge Danger"]) {
      const annotated = `${heading} <!-- optional -->`;
      assert.deepEqual(checkPrBody(VALID_BODY.replace(heading, annotated)), []);
      assert.ok(
        checkPrBody(VALID_BODY.replace(heading, `> ${annotated}`)).includes(`missing "${heading}"`),
      );
    }
  });

  it("counts only visible HTML screenshots with a nonblank src in Summary and Evidence", () => {
    const image = '<img width="800" src="https://example.org/run.png" />';
    const body = (html: string) =>
      withEvidence(`**Before:** ${html}\n\n**After:**\n\n${html}`).replace(
        "Add baseline check.",
        html,
      );
    assert.deepEqual(checkPrBody(body(image)), []);
    for (const separator of ["\n", " <!--\n>\n> -->"]) {
      const inline = withEvidence(`> **Before:** failed${separator}${image} **After:** passed`);
      assert.match(checkPrBody(inline).join("\n"), /missing .*After/);
    }
    for (const empty of ["<img>", '<img src="  ">', `<!-- ${image} -->`, "<div></div>"]) {
      const problems = checkPrBody(body(empty));
      assert.ok(problems.includes('"## Summary" is empty'));
      assert.ok(problems.includes('"## Evidence" is empty'));
    }
  });

  it("counts visible text in raw HTML blocks across all required sections", () => {
    const body = withEvidence(
      "**Before:**\n\n<pre>failure output</pre>\n\n**After:**\n\n<pre>passing output</pre>",
    )
      .replace("Add baseline check.", "<p>Add baseline check.</p>")
      .replace("two-way", "\n\n<div><strong>two-way</strong></div>");
    assert.deepEqual(checkPrBody(body), []);
  });

  it("rejects empty, commented and non-rendered HTML in PR sections", () => {
    for (const html of [
      "<div></div>",
      "<p>   </p>",
      "<p><!-- hidden --></p>",
      "<script>hidden()</script>",
      "<style>p { color: red }</style>",
    ]) {
      const body = withEvidence(`**Before:** failed\n\n**After:**\n\n${html}`)
        .replace("Add baseline check.", html)
        .replace("tooling", `\n\n${html}`);
      const problems = checkPrBody(body).join("\n");
      assert.match(problems, /Summary.*empty/, html);
      assert.match(problems, /empty .*After/, html);
      assert.match(problems, /Blast Radius/, html);
    }
  });

  it("does not fill inline fields with script or style text", () => {
    for (const html of [
      "<script>hidden()</script>",
      "<style>p { color: red }</style>",
      "*<script>hidden()</script>*",
      "*<script>&lt;/script&gt;hidden</script>*",
      "<script>hidden\n\nstill hidden</script>",
    ]) {
      const body = withEvidence(`**Before:** ${html}\n**After:** passed`);
      assert.match(checkPrBody(body).join("\n"), /empty .*Before/, html);
    }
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

    const fencedFakeEvidence = [
      "## Summary",
      "",
      "```md",
      "## Evidence",
      "Fake example inside code block",
      "```",
      "",
      "## Evidence",
      "",
      "- **Before:**",
      "  **After:**",
      "",
      "## Merge Danger",
      "",
      "**Door:** two-way",
      "**Blast Radius:** tooling",
      "",
    ].join("\n");
    assert.match(checkPrBody(fencedFakeEvidence).join("\n"), /"## Evidence" is empty/);
  });

  it("optionally checks the branch during local PR preflight", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-local-"));
    try {
      const file = join(dir, "body.md");
      writeFileSync(file, VALID_BODY);
      const check = (...args: string[]) =>
        spawnSync(process.execPath, ["tools/repo.ts", "pr", "--body-file", file, ...args], {
          encoding: "utf8",
        });
      assert.equal(check().status, 0);
      const invalid = check("--branch", "fix/API");
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /error: .*fix\/API/);
      assert.equal(check("--branch", "fix/api", "--title", "fix: handle timeout").status, 0);
      assert.equal(check("--branch").status, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the PR head branch in draft events through the CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-head-"));
    try {
      const eventPath = join(dir, "event.json");
      const check = (ref?: string) => {
        const event = {
          repository: { full_name: "GFMFA/gfmfa" },
          pull_request: {
            number: 6,
            head: { ref },
            base: { ref: "main" },
            title: "feat: add tooling check",
            body: VALID_BODY,
            draft: true,
          },
        };
        writeFileSync(eventPath, JSON.stringify(event));
        return spawnSync(process.execPath, ["tools/repo.ts", "pr"], {
          encoding: "utf8",
          env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
        });
      };
      const invalid = check("portal-ui");
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /::error::.*portal-ui.*<type>\/<topic>/);
      const missing = check();
      assert.equal(missing.status, 1);
      assert.match(
        missing.stderr,
        /::error::GITHUB_EVENT_PATH is missing required pull_request fields/,
      );
      assert.equal(check("feat/portal-ui").status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores unticked checkboxes from untrusted comments while enforcing maintainer comments", () => {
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
    } finally {
      if (prevEventPath === undefined) {
        delete process.env.GITHUB_EVENT_PATH;
      } else {
        process.env.GITHUB_EVENT_PATH = prevEventPath;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts unticked GitHub task checkboxes accurately", () => {
    const html = [
      '<input type="checkbox" class="task-list-item-checkbox" disabled checked>',
      '<input type="checkbox" class="task-list-item-checkbox" disabled>',
      '<input type="checkbox" class="other">',
    ].join("\n");
    assert.equal(countUntickedTasks([html]), 1);
  });

  it("blocks non-draft PRs with unticked tasks on a closing issue and skips draft PRs", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-pr-event-"));
    const prevEventPath = process.env.GITHUB_EVENT_PATH;
    try {
      const eventPath = join(dir, "event.json");
      const mockGh = (args: readonly string[]): unknown => {
        if (args[0] === "pr") {
          return { closingIssuesReferences: [{ number: 12 }] };
        }
        if (args[1] === "repos/GFMFA/gfmfa/issues/12") {
          return { body_html: '<input type="checkbox" class="task-list-item-checkbox" disabled>' };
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
      assert.equal(runPr([], { ghJsonFn: mockGh }), 1);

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
