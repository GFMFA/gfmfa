import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { checkCommitMsgFile, checkTitle } from "../lib/commit-msg.ts";

describe("commit-msg", () => {
  it("accepts single-line Conventional Commits without scope", () => {
    assert.deepEqual(checkTitle("feat: add website homepage"), []);
    assert.deepEqual(checkTitle("fix!: drop legacy redirect"), []);
    assert.deepEqual(checkTitle("chore: update biome config"), []);
  });

  it("rejects scopes, trailing periods, invalid types, and overlong titles", () => {
    assert.match(checkTitle("feat(site): add homepage")[0] ?? "", /scope/);
    assert.match(checkTitle("fix: handle timeout.")[0] ?? "", /period/);
    assert.match(checkTitle("fix: handle timeout.   ")[0] ?? "", /period/);
    assert.match(checkTitle("wip: draft changes")[0] ?? "", /not one of/);
    assert.match(checkTitle(`feat: ${"a".repeat(100)}`)[0] ?? "", /over 100/);
    assert.match(checkTitle("add homepage")[0] ?? "", /<type>: <subject>/);
  });

  it("allows bodies and trailers separated by a blank line while rejecting unwrapped second lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-commit-msg-"));
    try {
      const okFile = join(dir, "ok.txt");
      writeFileSync(
        okFile,
        "docs: clarify verification contract\n# Please enter the commit message\n# ------------------------ >8 ------------------------\nignored diff text\n",
        "utf8",
      );
      assert.deepEqual(checkCommitMsgFile(okFile), []);

      const bodyFile = join(dir, "body.txt");
      writeFileSync(
        bodyFile,
        "feat: add script\n\nExtra body line\n\nCo-authored-by: Bob <bob@example.com>\n",
        "utf8",
      );
      assert.deepEqual(checkCommitMsgFile(bodyFile), []);

      const badFile = join(dir, "bad.txt");
      writeFileSync(badFile, "feat: add script\nNo blank line before body\n", "utf8");
      assert.match(checkCommitMsgFile(badFile).join("\n"), /blank line/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
