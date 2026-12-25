import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { gitText, runPnpmAsync } from "../lib/git.ts";
import { runPrePush } from "../lib/pre-push.ts";
import { discoverTestTasks, runTests, runVerify } from "../lib/verify.ts";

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
  it("fails verification on Biome warnings", async () => {
    const dir = initTempRepo("gfmfa-verify-biome-");
    try {
      copyFileSync("biome.json", join(dir, "biome.json"));
      writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
      symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "junction");
      writeFileSync(
        join(dir, "warning.css"),
        ".card a {\n  color: red;\n}\na {\n  color: blue;\n}\n",
      );

      await assert.rejects(runVerify(dir), /biome check failed:[\s\S]*noDescendingSpecificity/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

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

  it("checks every remote branch target before verification, ignoring tags and deletions", async () => {
    const dir = initTempRepo("gfmfa-target-");
    try {
      const head = gitText(["rev-parse", "HEAD"], { cwd: dir }).stdout.trim();
      const zero = "0".repeat(40);
      const updates = [
        `refs/heads/local ${head} refs/heads/fix/api-v2 ${zero}`,
        `HEAD ${head} refs/tags/v1 ${zero}`,
        `(delete) ${zero} refs/heads/legacy ${head}`,
      ].join("\n");
      let verified = 0;
      const verify = async () => {
        verified += 1;
      };
      await assert.rejects(
        runPrePush(dir, `${updates}\nHEAD ${head} refs/heads/bad-name ${head}`, verify),
        /bad-name.*<type>\/<topic>/,
      );
      await assert.rejects(
        runPrePush(dir, `HEAD ${head} refs/heads/fix/api\u00a0 ${zero}\r\n`, verify),
        /fix\/api\u00a0.*<type>\/<topic>/,
      );
      assert.equal(verified, 0);
      await runPrePush(dir, updates, verify);
      assert.equal(verified, 1);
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
            `refs/heads/other 1111111111111111111111111111111111111111 refs/heads/fix/other ${zeroSha}\n`,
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
      const baselines: unknown[] = [];
      const capture: Parameters<typeof runPrePush>[2] = async (_root, baseline) => {
        baselines.push(baseline);
      };
      const push = (from: string) => `refs/heads/topic ${headSha} refs/heads/feat/topic ${from}\n`;
      await runPrePush(dir, push(headSha) + push("1".repeat(40)), capture);
      await runPrePush(dir, push(headSha) + push(zeroSha), capture);
      await runPrePush(dir, push("unknown"), capture);
      assert.deepEqual(baselines, [[headSha, "1".repeat(40)], "all", "all"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not interpret shell metacharacters in runPnpmAsync arguments", async () => {
    const res = await runPnpmAsync(["--version", "&", "echo", "injected-command"]);
    assert.equal(res.stdout.includes("injected-command"), false);
  });
});
it("scopes local verification to staged and untracked projects but checks all on shared edits", () => {
  const dir = initTempRepo("guard-");
  try {
    for (const name of ["one", "two", "three"]) {
      const path = join(dir, "projects", name);
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, "verify.json"),
        JSON.stringify({ command: [process.execPath, "-e", "process.exit(1)"] }),
      );
    }
    gitText(["add", "."], { cwd: dir });
    gitText(["commit", "-m", "test: fixtures"], { cwd: dir });
    writeFileSync(join(dir, "projects/one/file"), "a");
    gitText(["add", "."], { cwd: dir });
    writeFileSync(join(dir, "projects/two/file"), "b");
    const verify = (...args: string[]) =>
      spawnSync(process.execPath, [resolve("tools/repo.ts"), "verify", ...args], {
        cwd: dir,
        encoding: "utf8",
      }).stderr;
    const output = verify();
    assert.match(output, /projects\/one failed/);
    assert.match(output, /projects\/two failed/);
    assert.doesNotMatch(output, /projects\/three failed/);
    assert.match(verify("--all"), /projects\/three failed/);
    writeFileSync(join(dir, "shared"), "x");
    assert.match(verify(), /projects\/three failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
