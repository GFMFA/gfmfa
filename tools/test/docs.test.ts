import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { checkDocs } from "../lib/docs.ts";
import { gitText, RepoError } from "../lib/git.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

function initTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "gfmfa-md-links-"));
  const init = gitText(["init"], { cwd: dir });
  assert.equal(init.returncode, 0, init.stderr);
  return dir;
}

describe("documentation architecture and relative-link check", () => {
  it("reports missing local and cross-file anchors at their source lines", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(join(dir, "target.md"), "# Exists\n");
      const source = join(dir, "source.md");
      writeFileSync(source, "# Source\n[local](#source) [other](target.md#exists)\n");
      assert.doesNotThrow(() => checkDocs(dir));
      writeFileSync(source, "# Source\n[local](#absent)\n[other](target.md#absent)\n");
      assert.throws(
        () => checkDocs(dir),
        (error) => {
          assert.ok(error instanceof RepoError);
          assert.match(error.message, /source\.md:2:.*missing anchor.*#absent/);
          assert.match(error.message, /source\.md:3:.*missing anchor.*target\.md#absent/);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches rendered headings, duplicate suffixes and explicit HTML anchors", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(join(dir, "source.ts"), "export {};\n");
      writeFileSync(
        join(dir, "target.md"),
        [
          "# **Café**: [Run](source.ts) `now`!",
          "",
          "*Café*: Run now?",
          "===============",
          "",
          "### Café Run now",
          "",
          '<div data-id="fake" ID="Custom&amp;ID"><a name=legacy></a></div>',
          "",
          "See <span id='inline'>here</span>.",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "guide.md"),
        [
          "[first](target.md#caf%C3%A9-run-now)",
          "[second](target.md#café-run-now-1)",
          "[third](target.md#café-run-now-2)",
          "[block](target.md#Custom%26ID) [named](target.md#legacy) [inline](target.md#inline)",
          "[line](source.ts#L1) [directory](./#ignored)",
        ].join("\n"),
      );
      assert.doesNotThrow(() => checkDocs(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails CLI verification when only code or comments contain the requested anchors", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(
        join(dir, "target.markdown"),
        [
          "~~~",
          "# Fenced",
          "[ignored](#absent)",
          "~~~",
          "",
          "    # Indented",
          "",
          "`<a name=inline></a>`",
          "",
          "<!--",
          "# Hidden",
          '<span id="comment"></span>',
          "-->",
          "",
          "# Visible",
          '<a data-id="fake"></a>',
        ].join("\n"),
      );
      const absent = ["fenced", "indented", "inline", "hidden", "comment", "fake", "visible-1"];
      writeFileSync(
        join(dir, "source.md"),
        [...absent, "visible"].map((id) => `[jump](target.markdown#${id})`).join("\n"),
      );
      const result = spawnSync(process.execPath, [join(REPO_ROOT, "tools/repo.ts"), "verify"], {
        cwd: dir,
        encoding: "utf8",
      });
      assert.equal(result.status, 1);
      for (const [index, id] of absent.entries()) {
        assert.ok(
          result.stderr.includes(
            `source.md:${index + 1}: missing anchor in relative link "target.markdown#${id}"`,
          ),
          result.stderr,
        );
      }
      assert.doesNotMatch(result.stderr, /source\.md:8:|#absent/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks relative HTML links at the attribute line", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(join(dir, "target.md"), "# Exists\n");
      writeFileSync(
        join(dir, "guide.md"),
        [
          '<div><a href="target.md#exists">Valid</a>',
          "<a",
          ' href="target.md#gone">Broken</a></div>',
          "",
          'Inline <a href="#missing">link</a>.',
        ].join("\n"),
      );
      assert.throws(
        () => checkDocs(dir),
        (error) => {
          assert.ok(error instanceof RepoError);
          assert.match(error.message, /guide\.md:3:.*target\.md#gone/);
          assert.match(error.message, /guide\.md:5:.*#missing/);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not interpret GitHub footnote text as a reference destination", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(join(dir, "guide.md"), "Note[^1].\n\n[^1]: Explanation\n");
      assert.doesNotThrow(() => checkDocs(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("trims rendered headings before assigning duplicate suffixes", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(
        join(dir, "guide.md"),
        [
          '# <a id="legacy"></a> Title',
          "## Title <!-- todo -->",
          "[old](#legacy) [first](#title) [second](#title-1)",
        ].join("\n"),
      );
      assert.doesNotThrow(() => checkDocs(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores anchors and destinations across Markdown blocks inside an HTML comment", () => {
    const dir = initTempGitRepo();
    try {
      const guide = join(dir, "guide.md");
      const blocks = [
        "<div>\n<!--",
        "# Hidden",
        "[bad](missing.md)",
        "[ref]: absent.md",
        '<span id="bad"></span>',
        "-->\n</div>",
        "# Visible",
        "[ok](#visible)",
      ];
      writeFileSync(guide, blocks.join("\n\n"));
      assert.doesNotThrow(() => checkDocs(dir));
      blocks.push("[heading](#hidden) [element](#bad)");
      writeFileSync(guide, blocks.join("\n\n"));
      assert.throws(
        () => checkDocs(dir),
        (error) => {
          assert.ok(error instanceof RepoError);
          assert.match(error.message, /missing anchor.*#hidden/);
          assert.match(error.message, /missing anchor.*#bad/);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks links between unmatched backticks in separate GFM table cells", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(
        join(dir, "guide.md"),
        "| A | B |\n| --- | --- |\n| ` | [link](missing.md) ` |\n",
      );
      assert.throws(() => checkDocs(dir), /guide\.md:3:.*missing\.md/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("trims HTML URLs before classifying external and relative destinations", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(join(dir, "logo.png"), "");
      writeFileSync(
        join(dir, "guide.md"),
        '<a href=" https://example.org ">link</a> <img src=" logo.png ">',
      );
      assert.doesNotThrow(() => checkDocs(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resumes after an HTML comment closes and preserves non-ASCII URL spaces", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(join(dir, "target.md"), "# Target");
      writeFileSync(
        join(dir, "guide.md"),
        '<div>\n<!--\n\n<div>--!></div>\n\n<a href="&nbsp;target.md">link</a>',
      );
      assert.throws(() => checkDocs(dir), /guide\.md:6:.*\u00a0target\.md/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes on valid relative links while ignoring code blocks, inline code, comments, escaped brackets, and external URLs", () => {
    const dir = initTempGitRepo();
    try {
      mkdirSync(join(dir, "docs", "sub"), { recursive: true });
      writeFileSync(join(dir, "README.md"), "# Root\n", "utf8");
      writeFileSync(join(dir, "docs", "target.md"), "# Target\n", "utf8");
      writeFileSync(join(dir, "docs", "with space.md"), "# Space\n", "utf8");
      writeFileSync(join(dir, "docs", "sub", "note(1).md"), "# Paren\n", "utf8");

      writeFileSync(
        join(dir, "docs", "guide.md"),
        [
          "# Guide",
          "",
          "Valid links:",
          "- [Root](../README.md)",
          '- [Target](./target.md#target "Title")',
          "- [Directory](./sub/)",
          "- [Space](<./with space.md>)",
          "- [Encoded](with%20space.md?raw=1#space)",
          "- [Paren](sub/note(1).md)",
          "- [Escaped paren](sub/note\\(1\\).md)",
          "- [Ref][ref-target]",
          "",
          "Ignored non-relative, escaped, or code links:",
          "- [External](https://example.com/missing.md)",
          "- [Mail](mailto:test@example.com)",
          "- Escaped bracket: \\[Not a link](./missing-escaped.md)",
          "- Inline code: `[Not a link](./missing-inline.md)` and `` `[also ignored](./missing2.md)` ``",
          "- <!-- [Commented](./missing-comment.md) -->",
          "",
          "      [Indented code block](./missing-indented.md)",
          "",
          "> ```markdown",
          "> [Quoted fenced](./missing-quoted-fence.md)",
          "> ```",
          "",
          "- ```markdown",
          "  [List-item fenced](./missing-list-fence.md)",
          "  ```",
          "",
          "```markdown",
          "> ```",
          "[Inside normal fence after quoted delimiter](./missing-inside-normal.md)",
          "```",
          "",
          "~~~markdown",
          "[Fenced tilde](./missing-tilde.md)",
          "~~~",
          "",
          "[ref-target]: ./target.md",
          "",
        ].join("\n"),
        "utf8",
      );

      assert.doesNotThrow(() => checkDocs(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on broken inline, multiline, reference, comment-adjacent, gitignored, and repo-escaping relative links", () => {
    const dir = initTempGitRepo();
    try {
      mkdirSync(join(dir, "docs"), { recursive: true });
      mkdirSync(join(dir, ".local"), { recursive: true });
      writeFileSync(join(dir, ".gitignore"), ".local/\n", "utf8");
      writeFileSync(join(dir, ".local", "secret.md"), "# Local only\n", "utf8");

      const inlineDoc = join(dir, "docs", "broken-inline.md");
      writeFileSync(
        inlineDoc,
        ["# Broken", "", "See [missing guide](./does-not-exist.md#top).", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkDocs(dir), /docs\/broken-inline\.md:3:.*does-not-exist\.md/);
      rmSync(inlineDoc);

      const multilineDoc = join(dir, "docs", "broken-multiline.md");
      writeFileSync(
        multilineDoc,
        ["# Multiline", "", "See [guide](", "  ./missing-multiline.md", ").", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkDocs(dir), /docs\/broken-multiline\.md:3:.*missing-multiline\.md/);
      rmSync(multilineDoc);

      const commentCodeDoc = join(dir, "docs", "comment-in-code.md");
      writeFileSync(
        commentCodeDoc,
        [
          "# Code comment",
          "",
          "Literal `<!--` in code.",
          "See [broken](./after-code.md).",
          "",
        ].join("\n"),
        "utf8",
      );
      assert.throws(() => checkDocs(dir), /docs\/comment-in-code\.md:4:.*after-code\.md/);
      rmSync(commentCodeDoc);

      const commentedFenceDoc = join(dir, "docs", "commented-fence.md");
      writeFileSync(
        commentedFenceDoc,
        ["<!--", "```markdown", "-->", "", "See [broken](./after-commented-fence.md).", ""].join(
          "\n",
        ),
        "utf8",
      );
      assert.throws(
        () => checkDocs(dir),
        /docs\/commented-fence\.md:5:.*after-commented-fence\.md/,
      );
      rmSync(commentedFenceDoc);

      const unclosedQuotedFenceDoc = join(dir, "docs", "unclosed-quoted-fence.md");
      writeFileSync(
        unclosedQuotedFenceDoc,
        [
          "> ```markdown",
          "> [Example](./ignored-in-quote.md)",
          "",
          "See [broken](./after-unclosed-quote.md).",
          "",
        ].join("\n"),
        "utf8",
      );
      assert.throws(
        () => checkDocs(dir),
        /docs\/unclosed-quoted-fence\.md:4:.*after-unclosed-quote\.md/,
      );
      rmSync(unclosedQuotedFenceDoc);

      const localLinkDoc = join(dir, "docs", "local-link.md");
      writeFileSync(
        localLinkDoc,
        ["# Local link", "", "See [local](../.local/secret.md).", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkDocs(dir), /docs\/local-link\.md:3:.*\.local\/secret\.md/);
      rmSync(localLinkDoc);

      const refDoc = join(dir, "docs", "broken-ref.md");
      writeFileSync(
        refDoc,
        ["# Broken Ref", "", "See [ref][gone].", "", "[gone]: ../no-such-file.md", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkDocs(dir), /docs\/broken-ref\.md:5:.*no-such-file\.md/);
      rmSync(refDoc);

      const escapeDoc = join(dir, "docs", "escape.md");
      writeFileSync(
        escapeDoc,
        ["# Escape", "", "See [outside](../../../../../../../etc/passwd).", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkDocs(dir), /docs\/escape\.md:3:/);
      rmSync(escapeDoc);

      assert.doesNotThrow(() => checkDocs(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips binary and dist sources but checks anchors linked from outside dist", () => {
    const dir = initTempGitRepo();
    try {
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(join(dir, "dist", "generated.md"), "See [missing](./missing.md).\n", "utf8");
      assert.doesNotThrow(() => checkDocs(dir));

      writeFileSync(join(dir, "binary.md"), Buffer.from([0x00, 0x5b, 0x78, 0x5d, 0x28]));
      const entries = [
        { relPath: "binary.md", isBinary: true },
        { relPath: "dist/generated.md", isBinary: false },
      ];
      assert.doesNotThrow(() => checkDocs(dir, entries));

      writeFileSync(join(dir, "guide.md"), "[jump](dist/generated.md#absent)\n");
      assert.throws(() => checkDocs(dir), /guide\.md:1:.*missing anchor.*#absent/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces downward-only pointers and ADR-directory links", () => {
    const dir = initTempGitRepo();
    try {
      mkdirSync(join(dir, "docs", "adr"), { recursive: true });
      writeFileSync(
        join(dir, "AGENTS.md"),
        "# AGENTS\n\nSee [README](README.md) and [ADRs](docs/adr/).\n",
      );
      writeFileSync(join(dir, "README.md"), "# Root\n\nSee [ADRs](docs/adr/).\n");
      writeFileSync(join(dir, "docs", "adr", "0001-choice.md"), "# Choice\n");
      writeFileSync(join(dir, "docs", "adr", "0002-next.md"), "# Next\n");
      assert.doesNotThrow(() => checkDocs(dir));

      writeFileSync(join(dir, "README.md"), "# Root\n\nSee [AGENTS](AGENTS.md).\n");
      assert.throws(() => checkDocs(dir), /must not point back to AGENTS\.md/);

      writeFileSync(join(dir, "README.md"), "# Root\n\nSee [ADR](docs/adr/0001-choice.md).\n");
      assert.throws(() => checkDocs(dir), /links an individual ADR/);
      writeFileSync(
        join(dir, "README.md"),
        '# Root\n\n<a href="docs/adr/0001-choice.md">ADR</a>\n',
      );
      assert.throws(() => checkDocs(dir), /links an individual ADR/);

      writeFileSync(join(dir, "README.md"), "# Root\n\nSee [ADRs](docs/adr/).\n");
      writeFileSync(
        join(dir, "docs", "adr", "0001-choice.md"),
        "# Choice\n\nSee [0002](0002-next.md).\n",
      );
      assert.throws(() => checkDocs(dir), /links an individual ADR/);
      writeFileSync(
        join(dir, "docs", "adr", "0001-choice.md"),
        '# Choice\n\n<a href="0002-next.md">Next</a>\n',
      );
      assert.throws(() => checkDocs(dir), /links an individual ADR/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces a single non-binary repository-root AGENTS.md", () => {
    const dir = initTempGitRepo();
    try {
      writeFileSync(join(dir, "AGENTS.md"), "# AGENTS\n", "utf8");
      assert.doesNotThrow(() => checkDocs(dir, [{ relPath: "AGENTS.md", isBinary: false }]));
      assert.doesNotThrow(() =>
        checkDocs(dir, [
          { relPath: "AGENTS.md", isBinary: false },
          { relPath: "dist/AGENTS.md", isBinary: false },
        ]),
      );

      for (const badPath of [
        "projects/portal/AGENTS.md",
        "tools\\AGENTS.md",
        "projects/portal/agents.md",
        "tools\\Agents.md",
        "agents.md",
      ]) {
        assert.throws(
          () => checkDocs(dir, [{ relPath: badPath, isBinary: false }]),
          /AGENTS\.md at the repository root/,
        );
      }
      assert.throws(
        () => checkDocs(dir, [{ relPath: "projects/portal/AGENTS.md", isBinary: true }]),
        /AGENTS\.md at the repository root/,
      );
      assert.throws(
        () => checkDocs(dir, [{ relPath: "AGENTS.md", isBinary: true }]),
        /AGENTS\.md:1:.*expected a text file/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects general relative-link cycles of length >= 2 while allowing same-file anchors and directory links", () => {
    const dir = initTempGitRepo();
    try {
      mkdirSync(join(dir, "projects", "portal"), { recursive: true });
      writeFileSync(join(dir, "README.md"), "# Root\n\n[Portal](projects/portal/README.md)\n");
      writeFileSync(
        join(dir, "projects", "portal", "README.md"),
        "# Portal\n\n[Root](../../README.md)\n",
      );
      assert.throws(
        () => checkDocs(dir),
        /README\.md:3:.*relative-link cycle "README\.md -> projects\/portal\/README\.md -> README\.md"/,
      );

      writeFileSync(join(dir, "projects", "portal", "README.md"), "# Portal\n\n[Self](#portal)\n");
      assert.doesNotThrow(() => checkDocs(dir));

      writeFileSync(join(dir, "entry.md"), "# Entry\n\n[A](a.md)\n");
      writeFileSync(join(dir, "a.md"), "# A\n\n[B](b.md#b)\n");
      writeFileSync(join(dir, "b.md"), "# B\n\n[C](c.md)\n");
      writeFileSync(join(dir, "c.md"), '# C\n\n<a href="a.md">A</a>\n');
      assert.throws(
        () => checkDocs(dir),
        (err) => {
          assert.ok(err instanceof RepoError);
          assert.match(
            err.message,
            /a\.md:3:.*relative-link cycle "a\.md -> b\.md -> c\.md -> a\.md"/,
          );
          assert.doesNotMatch(err.message, /entry\.md/);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes cleanly on this repository's tracked Markdown files", () => {
    assert.doesNotThrow(() => checkDocs(REPO_ROOT));
  });
});
