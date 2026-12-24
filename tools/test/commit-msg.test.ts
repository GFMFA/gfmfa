import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  ALLOWED_COMMIT_TYPES,
  checkBranchName,
  checkCommitMsgFile,
  checkTitle,
} from "../lib/commit-msg.ts";

it("requires a commit type and one lowercase ASCII kebab-case branch topic", () => {
  for (const type of ALLOWED_COMMIT_TYPES) {
    assert.deepEqual(checkBranchName(`${type}/api-v2`), []);
  }
  for (const branch of [
    "bad-name",
    "wip/topic",
    "Feat/topic",
    "fix/",
    "fix/Topic",
    "fix/a/b",
    "fix/a_b",
    "fix/caf\u00e9",
    "fix/-a",
    "fix/a-",
    "fix/a--b",
  ]) {
    assert.match(checkBranchName(branch).join("\n"), /<type>\/<topic>/, branch);
  }
});

describe("commit-msg", () => {
  it("accepts single-line Conventional Commits without scope", () => {
    assert.deepEqual(checkTitle("feat: add website homepage"), []);
    assert.deepEqual(checkTitle("fix!: drop legacy redirect"), []);
    assert.deepEqual(checkTitle("chore: update biome config"), []);
  });

  it("rejects scopes, trailing periods, invalid types, and overlong titles", () => {
    assert.match(checkTitle("feat(site): add homepage")[0] ?? "", /scope/);
    assert.match(checkTitle("fix: handle timeout.")[0] ?? "", /period/);
    assert.match(checkTitle("wip: draft changes")[0] ?? "", /not one of/);
    assert.match(checkTitle(`feat: ${"a".repeat(100)}`)[0] ?? "", /over 100/);
    assert.match(checkTitle("add homepage")[0] ?? "", /<type>: <subject>/);
  });

  it("checks commit-msg files while ignoring git comment lines and scissors", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-commit-msg-"));
    try {
      const okFile = join(dir, "ok.txt");
      writeFileSync(
        okFile,
        "docs: clarify verification contract\n# Please enter the commit message\n# ------------------------ >8 ------------------------\nignored diff text\n",
        "utf8",
      );
      assert.deepEqual(checkCommitMsgFile(okFile), []);

      const badFile = join(dir, "bad.txt");
      writeFileSync(badFile, "feat: add script\n\nExtra body line\n", "utf8");
      assert.match(checkCommitMsgFile(badFile).join("\n"), /body or trailers/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
