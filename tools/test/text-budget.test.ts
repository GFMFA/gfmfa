import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { gitText, listWorkspaceEntries } from "../lib/git.ts";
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

  it("allows only the root AGENTS.md and accepts nested project guides", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-budget-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "projects", "portal"), { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), "Root guide");
    writeFileSync(join(dir, "projects/portal/README.md"), "a".repeat(CONTEXT_ENTRY_MAX_BYTES + 1));
    checkTextBudgets(dir, [
      { relPath: "AGENTS.md", isBinary: false },
      { relPath: "projects/portal/README.md", isBinary: false },
    ]);
  });

  for (const relPath of [
    "projects/portal/AGENTS.md",
    "tools\\AGENTS.md",
    "projects/portal/agents.md",
    "tools\\Agents.md",
    "agents.md",
  ]) {
    it(`rejects noncanonical guide path ${relPath}`, (t) => {
      const dir = mkdtempSync(join(tmpdir(), "gfmfa-budget-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      mkdirSync(dirname(join(dir, relPath)), { recursive: true });
      writeFileSync(join(dir, relPath), "Short guide");
      assert.throws(
        () => checkTextBudgets(dir, [{ relPath, isBinary: false }]),
        /AGENTS\.md.*repository root.*projects\/<name>\/README\.md.*docs\//,
      );
    });
  }

  it("rejects binary root AGENTS.md instead of skipping the text budget", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-budget-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "AGENTS.md"), Buffer.alloc(CONTEXT_ENTRY_MAX_BYTES + 1));
    assert.throws(
      () => checkTextBudgets(dir, [{ relPath: "AGENTS.md", isBinary: true }]),
      /AGENTS\.md:1:.*text/,
    );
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

  it("rejects UTF-8 BOM, UTF-16 BOM, and invalid UTF-8 bytes while ignoring genuine binaries and dist outputs", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-encoding-"));
    try {
      assert.equal(gitText(["init", "-b", "main"], { cwd: dir }).returncode, 0);
      mkdirSync(join(dir, "dist"), { recursive: true });

      writeFileSync(join(dir, "valid.md"), "# 标题\n\nValid UTF-8 content.\n", "utf8");
      writeFileSync(
        join(dir, "icon.ico"),
        Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10, 0x00, 0x00]),
      );
      writeFileSync(
        join(dir, "dist", "bundle.js"),
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("export {}\n", "utf8")]),
      );
      assert.doesNotThrow(() => checkTextBudgets(dir));

      const utf8BomPath = join(dir, "utf8-bom.md");
      writeFileSync(
        utf8BomPath,
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# With BOM\n", "utf8")]),
      );
      assert.throws(() => checkTextBudgets(dir), /utf8-bom\.md:1:.*UTF-8 BOM/i);
      rmSync(utf8BomPath);

      const lockBomPath = join(dir, "pnpm-lock.yaml");
      writeFileSync(
        lockBomPath,
        Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from("lockfileVersion: '9.0'\n", "utf8"),
        ]),
      );
      assert.throws(() => checkTextBudgets(dir), /pnpm-lock\.yaml:1:.*UTF-8 BOM/i);
      rmSync(lockBomPath);

      const utf16LePath = join(dir, "utf16-le.md");
      writeFileSync(
        utf16LePath,
        Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Hello\n", "utf16le")]),
      );
      const utf16Entries = listWorkspaceEntries(dir);
      const utf16Entry = utf16Entries.find((entry) => entry.relPath === "utf16-le.md");
      assert.equal(utf16Entry?.isBinary, true);
      assert.throws(() => checkTextBudgets(dir, utf16Entries), /utf16-le\.md:1:.*UTF-16 BOM/i);
      rmSync(utf16LePath);

      const utf16BePath = join(dir, "utf16-be.txt");
      writeFileSync(utf16BePath, Buffer.from([0xfe, 0xff, 0x00, 0x48, 0x00, 0x69, 0x00, 0x0a]));
      assert.throws(() => checkTextBudgets(dir), /utf16-be\.txt:1:.*UTF-16 BOM/i);
      rmSync(utf16BePath);

      const gbkPath = join(dir, "gbk.txt");
      writeFileSync(gbkPath, Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]));
      assert.throws(() => checkTextBudgets(dir), /gbk\.txt:1:.*invalid UTF-8/i);
      rmSync(gbkPath);

      assert.doesNotThrow(() => checkTextBudgets(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
