import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { gitText, runPnpmAsync } from "../lib/git.ts";
import { runPrePush } from "../lib/pre-push.ts";
import { discoverTestTasks, runTests } from "../lib/verify.ts";

function initTempRepo(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  assert.equal(gitText(["init", "-b", "main"], { cwd: dir }).returncode, 0);
  assert.equal(gitText(["config", "user.email", "test@example.com"], { cwd: dir }).returncode, 0);
  assert.equal(gitText(["config", "user.name", "Test User"], { cwd: dir }).returncode, 0);
  writeFileSync(join(dir, "README.md"), "# temp\n", "utf8");
  assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
  assert.equal(gitText(["commit", "-m", "chore: init"], { cwd: dir }).returncode, 0);
  return dir;
}

describe("verify project discovery and pre-push", () => {
  it("dispatches polyglot verify.json commands and fails closed on invalid manifests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-verify-proj-"));
    try {
      mkdirSync(join(dir, "projects", "ok-polyglot"), { recursive: true });
      writeFileSync(
        join(dir, "projects", "ok-polyglot", "verify.json"),
        JSON.stringify({ command: [process.execPath, "-e", "process.exit(0)"] }),
        "utf8",
      );
      await assert.doesNotReject(() => runTests(dir));

      mkdirSync(join(dir, "projects", "failing-polyglot"), { recursive: true });
      writeFileSync(
        join(dir, "projects", "failing-polyglot", "verify.json"),
        JSON.stringify({ command: [process.execPath, "-e", "process.exit(1)"] }),
        "utf8",
      );
      await assert.rejects(() => runTests(dir), /projects\/failing-polyglot failed/);

      writeFileSync(
        join(dir, "projects", "failing-polyglot", "verify.json"),
        '{"command":[]}',
        "utf8",
      );
      assert.throws(() => discoverTestTasks(dir), /non-empty "command" string array/);

      rmSync(join(dir, "projects", "failing-polyglot", "verify.json"));
      writeFileSync(
        join(dir, "projects", "failing-polyglot", "package.json"),
        "{not valid json",
        "utf8",
      );
      assert.throws(() => discoverTestTasks(dir), /package\.json is invalid JSON/);

      writeFileSync(
        join(dir, "projects", "failing-polyglot", "package.json"),
        '{"scripts":{"test":false}}',
        "utf8",
      );
      assert.throws(() => discoverTestTasks(dir), /"scripts\.test" must be a non-empty string/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects dirty trees and non-HEAD pushes, skips delete-only pushes, and verifies clean HEAD pushes", async () => {
    const dir = initTempRepo("gfmfa-pre-push-");
    try {
      const headSha = gitText(["rev-parse", "HEAD"], { cwd: dir }).stdout.trim();
      const zeroSha = "0000000000000000000000000000000000000000";
      let verified = 0;
      const fakeVerify = async () => {
        verified += 1;
      };

      await runPrePush(dir, "", fakeVerify);
      await runPrePush(dir, `(delete) ${zeroSha} refs/heads/old ${headSha}\n`, fakeVerify);
      assert.equal(verified, 0);

      await assert.rejects(
        () =>
          runPrePush(
            dir,
            `refs/heads/other 1111111111111111111111111111111111111111 refs/heads/other ${zeroSha}\n`,
            fakeVerify,
          ),
        /check out the target branch/,
      );

      writeFileSync(join(dir, "untracked.txt"), "dirty\n", "utf8");
      await assert.rejects(
        () =>
          runPrePush(dir, `refs/heads/main ${headSha} refs/heads/main ${zeroSha}\n`, fakeVerify),
        /clean working tree/,
      );
      rmSync(join(dir, "untracked.txt"));

      await runPrePush(dir, `refs/heads/main ${headSha} refs/heads/main ${zeroSha}\n`, fakeVerify);
      assert.equal(verified, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not interpret shell metacharacters in runPnpmAsync arguments", async () => {
    const res = await runPnpmAsync(["--version", "&", "echo", "injected-command"]);
    assert.equal(res.stdout.includes("injected-command"), false);
  });
});
