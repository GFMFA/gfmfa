import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { gitText } from "../lib/git.ts";
import { checkMarkdownLinks } from "../lib/markdown-links.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

function initTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "gfmfa-md-links-"));
  const init = gitText(["init"], { cwd: dir });
  assert.equal(init.returncode, 0, init.stderr);
  return dir;
}

describe("tracked Markdown relative-link guardrail", () => {
  it("passes on valid relative links while ignoring code blocks, inline code, comments, escaped brackets, external URLs, and anchors", () => {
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
          '- [Target](./target.md#section "Title")',
          "- [Directory](./sub/)",
          "- [Space](<./with space.md>)",
          "- [Encoded](with%20space.md?raw=1#top)",
          "- [Paren](sub/note(1).md)",
          "- [Escaped paren](sub/note\\(1\\).md)",
          "- [Ref][ref-target]",
          "",
          "Ignored non-relative, escaped, or code links:",
          "- [External](https://example.com/missing.md)",
          "- [Mail](mailto:test@example.com)",
          "- [Anchor](#local-heading)",
          "- Escaped bracket: \\[Not a link](./missing-escaped.md)",
          "- Inline code: `[Not a link](./missing-inline.md)` and `` `[also ignored](./missing2.md)` ``",
          "- <!-- [Commented](./missing-comment.md) -->",
          "",
          "    [Indented code block](./missing-indented.md)",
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

      assert.doesNotThrow(() => checkMarkdownLinks(dir));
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
      assert.throws(
        () => checkMarkdownLinks(dir),
        /docs\/broken-inline\.md:3:.*does-not-exist\.md/,
      );
      rmSync(inlineDoc);

      const multilineDoc = join(dir, "docs", "broken-multiline.md");
      writeFileSync(
        multilineDoc,
        ["# Multiline", "", "See [guide](", "  ./missing-multiline.md", ").", ""].join("\n"),
        "utf8",
      );
      assert.throws(
        () => checkMarkdownLinks(dir),
        /docs\/broken-multiline\.md:3:.*missing-multiline\.md/,
      );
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
      assert.throws(() => checkMarkdownLinks(dir), /docs\/comment-in-code\.md:4:.*after-code\.md/);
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
        () => checkMarkdownLinks(dir),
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
        () => checkMarkdownLinks(dir),
        /docs\/unclosed-quoted-fence\.md:4:.*after-unclosed-quote\.md/,
      );
      rmSync(unclosedQuotedFenceDoc);

      const localLinkDoc = join(dir, "docs", "local-link.md");
      writeFileSync(
        localLinkDoc,
        ["# Local link", "", "See [local](../.local/secret.md).", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkMarkdownLinks(dir), /docs\/local-link\.md:3:.*\.local\/secret\.md/);
      rmSync(localLinkDoc);

      const refDoc = join(dir, "docs", "broken-ref.md");
      writeFileSync(
        refDoc,
        ["# Broken Ref", "", "See [ref][gone].", "", "[gone]: ../no-such-file.md", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkMarkdownLinks(dir), /docs\/broken-ref\.md:5:.*no-such-file\.md/);
      rmSync(refDoc);

      const escapeDoc = join(dir, "docs", "escape.md");
      writeFileSync(
        escapeDoc,
        ["# Escape", "", "See [outside](../../../../../../../etc/passwd).", ""].join("\n"),
        "utf8",
      );
      assert.throws(() => checkMarkdownLinks(dir), /docs\/escape\.md:3:/);
      rmSync(escapeDoc);

      assert.doesNotThrow(() => checkMarkdownLinks(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips binary entries and dist Markdown files", () => {
    const dir = initTempGitRepo();
    try {
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(join(dir, "dist", "generated.md"), "See [missing](./missing.md).\n", "utf8");
      assert.doesNotThrow(() => checkMarkdownLinks(dir));

      writeFileSync(join(dir, "binary.md"), Buffer.from([0x00, 0x5b, 0x78, 0x5d, 0x28]));
      const entries = [
        { relPath: "binary.md", isBinary: true },
        { relPath: "dist/generated.md", isBinary: false },
      ];
      assert.doesNotThrow(() => checkMarkdownLinks(dir, entries));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes cleanly on this repository's tracked Markdown files", () => {
    assert.doesNotThrow(() => checkMarkdownLinks(REPO_ROOT));
  });
});
