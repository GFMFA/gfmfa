import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  CONTEXT_ENTRY_MAX_BYTES,
  checkTextBudgets,
  DIGESTION_MAX_LINES,
  isExcludedFromBudget,
} from "../lib/text-budget.ts";

describe("text-budget", () => {
  it("excludes pnpm-lock.yaml, *-lock.json, *.lock, and dist outputs", () => {
    assert.equal(isExcludedFromBudget("pnpm-lock.yaml"), true);
    assert.equal(isExcludedFromBudget("projects/web/package-lock.json"), true);
    assert.equal(isExcludedFromBudget("projects/py/uv.lock"), true);
    assert.equal(isExcludedFromBudget("projects/web/dist/bundle.js"), true);
    assert.equal(isExcludedFromBudget("AGENTS.md"), false);
  });

  it("rejects oversized AGENTS.md and oversized regular text files while passing valid ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-budget-"));
    try {
      writeFileSync(join(dir, "AGENTS.md"), "a".repeat(512), "utf8");
      writeFileSync(join(dir, "README.md"), "line\n".repeat(10), "utf8");
      assert.doesNotThrow(() =>
        checkTextBudgets(dir, [
          { relPath: "AGENTS.md", isBinary: false },
          { relPath: "README.md", isBinary: false },
        ]),
      );

      writeFileSync(join(dir, "AGENTS.md"), "a".repeat(CONTEXT_ENTRY_MAX_BYTES + 1), "utf8");
      assert.throws(
        () => checkTextBudgets(dir, [{ relPath: "AGENTS.md", isBinary: false }]),
        /AGENTS\.md:1:.*ceiling 4096/,
      );

      writeFileSync(
        join(dir, "big.ts"),
        "export const x = 1;\n".repeat(DIGESTION_MAX_LINES + 1),
        "utf8",
      );
      assert.throws(
        () => checkTextBudgets(dir, [{ relPath: "big.ts", isBinary: false }]),
        /big\.ts:1:.*ceiling 800/,
      );

      writeFileSync(join(dir, "AGENTS.md"), `${"a".repeat(2047)}\r\n`.repeat(2), "utf8");
      assert.doesNotThrow(() => checkTextBudgets(dir, [{ relPath: "AGENTS.md", isBinary: false }]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
