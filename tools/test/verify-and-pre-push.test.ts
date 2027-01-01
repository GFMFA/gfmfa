import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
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
  it("forwards a running project's diagnostics before it exits", async (t) => {
    const dir = initTempRepo("gfmfa-live-output-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const project = join(dir, "projects", "alpha");
    mkdirSync(project, { recursive: true });
    const script = `console.error("broken input");
      setTimeout(() => process.exit(2), 5000);
      setInterval(() => {
        if (require("node:fs").existsSync("seen")) process.exit(1);
      }, 20);`;
    writeFileSync(
      join(project, "verify.json"),
      JSON.stringify({ command: [process.execPath, "-e", script] }),
    );
    const cli = spawn(process.execPath, [resolve("tools/repo.ts"), "test"], { cwd: dir });
    let feedback = "";
    cli.stderr.setEncoding("utf8").on("data", (chunk) => {
      feedback += chunk;
      if (feedback.includes("broken input")) writeFileSync(join(project, "seen"), "");
    });
    const [status] = await once(cli, "close");
    assert.equal(status, 1);
    assert.match(feedback, /projects\/alpha failed with exit code 1/);
    assert.equal(feedback.match(/broken input/g)?.length, 1);
  });

  it("fails verification on Biome warnings", async (t) => {
    t.mock.method(console, "log", () => {});
    t.mock.method(console, "error", () => {});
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

  it("dispatches polyglot verify.json commands and fails closed on invalid manifests", async (t) => {
    t.mock.method(console, "log", () => {});
    t.mock.method(console, "error", () => {});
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
      await runPrePush(
        dir,
        [
          `refs/heads/local ${headSha} refs/heads/prototype/new-layout ${zeroSha}`,
          `HEAD ${headSha} refs/tags/v1 ${zeroSha}`,
          `(delete) ${zeroSha} refs/heads/legacy ${headSha}`,
        ].join("\n"),
        fakeVerify,
      );
      assert.equal(verified, 2);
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
    assert.equal(res.returncode, 0, res.stderr);
    assert.match(res.stdout, /^\d+\.\d+\.\d+/);
    assert.equal(res.stdout.includes("injected-command"), false);
  });
});
it("scopes local verification to staged and untracked projects but checks all on shared edits", () => {
  const dir = initTempRepo("guard-");
  try {
    copyFileSync("biome.json", join(dir, "biome.json"));
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
    symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "junction");
    for (const name of ["one", "two", "three"]) {
      const path = join(dir, "projects", name);
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, "verify.json"),
        `{ "command": [${[process.execPath, "-e", "process.exit(1)"].map((value) => JSON.stringify(value)).join(", ")}] }\n`,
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
      });
    const output = verify();
    assert.notEqual(output.status, 0);
    assert.match(output.stderr, /projects\/one failed/);
    assert.match(output.stderr, /projects\/two failed/);
    assert.doesNotMatch(output.stderr, /projects\/three failed/);
    const all = verify("--all");
    assert.notEqual(all.status, 0);
    assert.match(all.stderr, /projects\/three failed/);
    const structural = verify("--structural");
    assert.equal(structural.status, 0, structural.stderr);
    assert.doesNotMatch(structural.stderr, /projects\/(one|two|three) failed/);
    writeFileSync(join(dir, "shared"), "x");
    const shared = verify();
    assert.notEqual(shared.status, 0);
    assert.match(shared.stderr, /projects\/three failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("fail-closed impacted verification tiers and --base", () => {
  function setupTierRepo(): string {
    const dir = initTempRepo("gfmfa-tiers-");
    copyFileSync("biome.json", join(dir, "biome.json"));
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n", "utf8");
    symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "junction");
    mkdirSync(join(dir, "tools", "test"), { recursive: true });
    writeFileSync(
      join(dir, "tools", "test", "smoke.test.ts"),
      'import { test } from "node:test";\n\ntest("fail", () => {\n  process.exitCode = 1;\n  throw new Error("tools-ran");\n});\n',
      "utf8",
    );
    for (const name of ["alpha", "beta"]) {
      const p = join(dir, "projects", name);
      mkdirSync(p, { recursive: true });
      writeFileSync(
        join(p, "verify.json"),
        `{\n  "command": [${[process.execPath, "-e", "process.exit(1)"].map((s) => JSON.stringify(s)).join(", ")}]\n}\n`,
        "utf8",
      );
    }
    assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
    assert.equal(gitText(["commit", "-m", "test: tier fixtures"], { cwd: dir }).returncode, 0);
    return dir;
  }

  function runCli(dir: string, ...args: string[]) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath, [resolve("tools/repo.ts"), "verify", ...args], {
      cwd: dir,
      env,
      encoding: "utf8",
    });
  }

  it("rejects a missing test entry until the project itself is removed", (t) => {
    const dir = setupTierRepo();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const project = join(dir, "projects", "alpha");
    writeFileSync(join(project, "check.py"), "raise SystemExit(1)\n");
    rmSync(join(project, "verify.json"));
    const missing = runCli(dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /projects\/alpha must define/);
    writeFileSync(join(project, "package.json"), "{}\n");
    assert.match(runCli(dir, "--structural").stderr, /projects\/alpha must define/);
    rmSync(project, { recursive: true });
    const removed = runCli(dir, "--structural");
    assert.equal(removed.status, 0, removed.stderr);
  });

  it("uses a smaller check declared by the project only when every changed input matches", (t) => {
    const dir = setupTierRepo();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const project = join(dir, "projects", "alpha");
    const manifest = join(project, "verify.json");
    writeFileSync(
      manifest,
      `{
  "command": ["node", "-e", "throw Error('full check')"],
  "whenOnly": {
    "paths": ["client/*.ts", "views/*.css"],
    "command": ["node", "-e", "throw Error('client check')"]
  }
}
`,
    );
    assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
    assert.equal(gitText(["commit", "-m", "test: client contract"], { cwd: dir }).returncode, 0);
    mkdirSync(join(project, "client"));
    mkdirSync(join(project, "views"));
    writeFileSync(join(project, "client", "page.ts"), "export {};\n");
    writeFileSync(join(project, "views", "layout.css"), "body {\n  color: red;\n}\n");

    const client = runCli(dir);
    assert.equal(client.status, 1);
    assert.match(client.stderr, /client check/);
    assert.doesNotMatch(client.stderr, /full check|biome check|projects\/beta failed/);

    writeFileSync(join(project, "worker.ts"), "export {};\n");
    const mixed = runCli(dir);
    assert.equal(mixed.status, 1);
    assert.match(mixed.stderr, /full check/);
    assert.doesNotMatch(mixed.stderr, /client check|biome check|projects\/beta failed/);
  });

  it("runs project checks for Markdown in a runtime directory", (t) => {
    const dir = setupTierRepo();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const assets = join(dir, "projects/alpha/public");
    mkdirSync(assets);
    writeFileSync(join(assets, "welcome.md"), "# Welcome\n");
    const result = runCli(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /projects\/alpha failed/);
    assert.doesNotMatch(result.stderr, /projects\/beta failed/);
  });

  it("skips behavioral suites on docs-only changes while still enforcing structural checks", () => {
    const dir = setupTierRepo();
    try {
      const config = join(dir, "projects", "alpha", "tsconfig.json");
      writeFileSync(config, '{"files":["missing.ts"]}\n');
      const structural = runCli(dir, "--structural");
      assert.equal(structural.status, 1);
      assert.match(structural.stderr, /missing\.ts/);
      assert.match(structural.stderr, /biome check failed/);
      assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
      assert.equal(
        gitText(["commit", "-m", "test: unrelated project"], { cwd: dir }).returncode,
        0,
      );
      mkdirSync(join(dir, "projects", "alpha", "docs"), { recursive: true });
      writeFileSync(join(dir, "README.md"), "# updated\n", "utf8");
      writeFileSync(join(dir, "projects", "alpha", "docs", "note.markdown"), "# note\n", "utf8");
      const ok = runCli(dir);
      assert.equal(ok.status, 0, ok.stderr);

      writeFileSync(join(dir, "README.md"), "# broken\n[missing](nope.md)\n", "utf8");
      const broken = runCli(dir);
      assert.notEqual(broken.status, 0);
      assert.match(broken.stderr, /broken relative link/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs only tools tests for tools-only changes and fails closed on .github markdown", () => {
    const dir = setupTierRepo();
    try {
      writeFileSync(join(dir, "tools", "helper.ts"), "export const x = 1;\n", "utf8");
      writeFileSync(join(dir, "README.md"), "# doc\n", "utf8");
      const toolsOnly = runCli(dir);
      assert.notEqual(toolsOnly.status, 0);
      assert.match(toolsOnly.stderr, /tools tests failed/);
      assert.doesNotMatch(toolsOnly.stderr, /projects\/(alpha|beta) failed/);

      rmSync(join(dir, "tools", "helper.ts"));
      mkdirSync(join(dir, ".github"), { recursive: true });
      writeFileSync(join(dir, ".github", "pull_request_template.md"), "## Summary\n", "utf8");
      const ghDoc = runCli(dir);
      assert.notEqual(ghDoc.status, 0);
      assert.match(ghDoc.stderr, /tools tests failed/);
      assert.match(ghDoc.stderr, /projects\/alpha failed/);
      assert.match(ghDoc.stderr, /projects\/beta failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports --base <ref> against diverged merge-base while pre-push checks full two-dot delta", async (t) => {
    t.mock.method(console, "log", () => {});
    t.mock.method(console, "error", () => {});
    const dir = setupTierRepo();
    try {
      assert.equal(gitText(["checkout", "-b", "feat/one"], { cwd: dir }).returncode, 0);
      writeFileSync(join(dir, "projects", "alpha", "app.ts"), "export const a = 1;\n", "utf8");
      writeFileSync(join(dir, "README.md"), "# feature\n", "utf8");
      assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
      assert.equal(gitText(["commit", "-m", "feat: alpha"], { cwd: dir }).returncode, 0);

      // Advance main with an unrelated beta edit so main and feat/one diverge.
      assert.equal(gitText(["checkout", "main"], { cwd: dir }).returncode, 0);
      writeFileSync(join(dir, "projects", "beta", "other.ts"), "export const b = 2;\n", "utf8");
      assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
      assert.equal(gitText(["commit", "-m", "feat: beta on main"], { cwd: dir }).returncode, 0);
      const advancedMain = gitText(["rev-parse", "HEAD"], { cwd: dir }).stdout.trim();
      assert.equal(gitText(["checkout", "feat/one"], { cwd: dir }).returncode, 0);

      // --base uses merge-base: only alpha changed on feat/one; beta on main is excluded.
      const scoped = runCli(dir, "--base", advancedMain);
      assert.notEqual(scoped.status, 0);
      assert.match(scoped.stderr, /projects\/alpha failed/);
      assert.doesNotMatch(scoped.stderr, /projects\/beta failed/);
      assert.doesNotMatch(scoped.stderr, /tools tests failed/);

      // pre-push string[] baseline uses two-dot diff: both alpha and beta must run.
      await assert.rejects(
        () => runVerify(dir, [advancedMain]),
        /projects\/alpha failed[\s\S]*projects\/beta failed/,
      );

      const badBase = runCli(dir, "--base", "refs/heads/does-not-exist");
      assert.notEqual(badBase.status, 0);
      assert.match(badBase.stderr, /projects\/beta failed/);
      assert.match(badBase.stderr, /tools tests failed/);

      const emptyDiff = runCli(dir, "--base", "HEAD");
      assert.notEqual(emptyDiff.status, 0);
      assert.match(emptyDiff.stderr, /projects\/beta failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the first push of a new origin branch against its fork point", (t) => {
    const dir = setupTierRepo();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    assert.equal(
      gitText(["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: dir }).returncode,
      0,
    );
    assert.equal(gitText(["checkout", "-b", "feature"], { cwd: dir }).returncode, 0);
    writeFileSync(join(dir, "projects", "alpha", "entry.ts"), "export {};\n");
    assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
    assert.equal(gitText(["commit", "-m", "feat: update alpha"], { cwd: dir }).returncode, 0);
    const head = gitText(["rev-parse", "HEAD"], { cwd: dir }).stdout.trim();
    const push = (remote: string, target: string) => {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      return spawnSync(process.execPath, [resolve("tools/repo.ts"), "pre-push", remote], {
        cwd: dir,
        env,
        input: `refs/heads/feature ${head} ${target} ${"0".repeat(40)}\n`,
        encoding: "utf8",
        timeout: 30_000,
      });
    };

    const feature = push("origin", "refs/heads/feature");
    assert.equal(feature.status, 1);
    assert.match(feature.stderr, /projects\/alpha failed/);
    assert.doesNotMatch(feature.stderr, /projects\/beta failed|tools tests failed/);
    const release = push("origin", "refs/tags/v1");
    assert.equal(release.status, 1);
    assert.match(release.stderr, /projects\/beta failed/);
    const other = push("elsewhere", "refs/heads/feature");
    assert.equal(other.status, 1);
    assert.match(other.stderr, /projects\/beta failed/);
  });

  it("fails closed on projects root files, mixed tools+project edits, and workspace dependencies", () => {
    const dir = setupTierRepo();
    try {
      // Unowned file directly under projects/ must fall back to full verification.
      writeFileSync(join(dir, "projects", "shared.json"), "{}\n", "utf8");
      const rootProjFile = runCli(dir);
      assert.notEqual(rootProjFile.status, 0);
      assert.match(rootProjFile.stderr, /tools tests failed/);
      assert.match(rootProjFile.stderr, /projects\/alpha failed/);
      assert.match(rootProjFile.stderr, /projects\/beta failed/);
      rmSync(join(dir, "projects", "shared.json"));

      // Mixed tools/ + project edit falls back to full verification.
      writeFileSync(join(dir, "tools", "helper.ts"), "export const x = 1;\n", "utf8");
      writeFileSync(join(dir, "projects", "alpha", "a.ts"), "export const a = 1;\n", "utf8");
      const mixed = runCli(dir);
      assert.notEqual(mixed.status, 0);
      assert.match(mixed.stderr, /tools tests failed/);
      assert.match(mixed.stderr, /projects\/alpha failed/);
      assert.match(mixed.stderr, /projects\/beta failed/);
      rmSync(join(dir, "tools", "helper.ts"));
      rmSync(join(dir, "projects", "alpha", "a.ts"));

      // Any workspace: dependency forces full verification even on docs-only edits.
      writeFileSync(
        join(dir, "projects", "alpha", "package.json"),
        '{\n  "dependencies": { "@repo/beta": "workspace:*" }\n}\n',
        "utf8",
      );
      assert.equal(gitText(["add", "."], { cwd: dir }).returncode, 0);
      assert.equal(gitText(["commit", "-m", "chore: workspace dep"], { cwd: dir }).returncode, 0);
      writeFileSync(join(dir, "README.md"), "# doc under workspace\n", "utf8");
      const wsDoc = runCli(dir);
      assert.notEqual(wsDoc.status, 0);
      assert.match(wsDoc.stderr, /tools tests failed/);
      assert.match(wsDoc.stderr, /projects\/beta failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
