import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(new URL("../../.github/workflows/portal.yml", import.meta.url), "utf8"),
);
const { deploy, browser, "portal-verify": verify } = workflow.jobs;

function evaluate(condition: string | undefined, context: object, success: boolean) {
  const source = condition?.trim().replace(/^\$\{\{(.*)\}\}$/s, "$1") ?? "success()";
  const functions = [
    ["success", success],
    ["always", true],
  ] as const;
  const definitions = functions.map(([name, result]) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: () => new data.BooleanData(result),
  }));
  const expression = new Parser(
    new Lexer(source).lex().tokens,
    Object.keys(context),
    definitions,
  ).parse();
  const evaluator = new Evaluator(
    expression,
    JSON.parse(JSON.stringify(context), data.reviver),
    new Map(definitions.map((fn) => [fn.name, fn])),
  );
  return evaluator.evaluate().coerceString();
}

function enabled(condition: string | undefined, context: object, success: boolean) {
  return evaluate(condition, context, success) === "true";
}

test("repository verification covers every Portal PR event and main push", () => {
  const repo = parse(
    readFileSync(new URL("../../.github/workflows/verify.yml", import.meta.url), "utf8"),
  );
  assert.deepEqual(repo.on.push, { branches: ["main"] });
  assert.deepEqual(repo.on.pull_request, { types: ["opened", "reopened", "synchronize"] });
  assert.deepEqual(workflow.on.pull_request.types, repo.on.pull_request.types);
  const job = repo.jobs.verify;
  const step = job.steps.find((step: Step) => step.run === "pnpm run verify:all");
  assert.ok(step);
  for (const event_name of ["pull_request", "push"]) {
    const ref = event_name === "push" ? "refs/heads/main" : "refs/pull/1/merge";
    const context = { github: { event_name, ref } };
    assert.ok(enabled(job.if, context, true) && enabled(step.if, context, true));
  }
});

test("main pushes and manual main runs release only after both checks pass", () => {
  assert.ok("workflow_dispatch" in workflow.on);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.ok(workflow.on.push.paths.includes("projects/portal/**"));
  assert.deepEqual(workflow.on.pull_request.paths, workflow.on.push.paths);
  assert.deepEqual(new Set(deploy.needs), new Set(["portal-verify", "browser"]));
  const results = ["success", "failure", "skipped", "cancelled"];
  for (const [event_name, ref, checkPortal, runBrowser, release] of [
    ["pull_request", "refs/pull/1/merge", false, true, false],
    ["push", "refs/heads/main", true, true, true],
    ["workflow_dispatch", "refs/heads/main", true, true, true],
    ["workflow_dispatch", "refs/heads/topic", false, false, false],
  ] as const) {
    const context = { github: { event_name, ref } };
    assert.equal(enabled(verify.if, context, true), checkPortal, JSON.stringify(context));
    assert.equal(enabled(browser.if, context, true), runBrowser, JSON.stringify(context));
    for (const check of results) {
      for (const journey of results) {
        const needs = { "portal-verify": { result: check }, browser: { result: journey } };
        const passed = check === "success" && journey === "success";
        assert.equal(
          enabled(deploy.if, { ...context, needs }, passed),
          release && passed,
          JSON.stringify({ ...context, needs }),
        );
      }
    }
  }
  assert.doesNotMatch(JSON.stringify(workflow), /PORTAL_DEPLOY/);
});

test("production runs serialize through verification and deployment without cancellation", () => {
  const push = {
    github: {
      workflow: "Portal",
      event_name: "push",
      ref: "refs/heads/main",
      run_id: 1,
      event: {},
    },
  };
  const nextPush = { github: { ...push.github, run_id: 2 } };
  const dispatch = {
    github: { ...push.github, event_name: "workflow_dispatch", run_id: 3 },
  };
  const pull = {
    github: {
      ...push.github,
      event_name: "pull_request",
      ref: "refs/pull/1/merge",
      event: { pull_request: { number: 1 } },
    },
  };
  const { group, "cancel-in-progress": cancel } = workflow.concurrency;
  const key = (context: object) =>
    group.replace(/\$\{\{.*?\}\}/g, (expr: string) => evaluate(expr, context, true));
  assert.equal(key(push), key(nextPush));
  assert.equal(key(push), key(dispatch));
  assert.notEqual(key(push), key(pull));
  assert.ok(!enabled(cancel, push, true));
  assert.ok(!enabled(cancel, dispatch, true));
  assert.ok(enabled(cancel, pull, true));
});

type Step = {
  run?: string;
  if?: string;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
};

test("release checks require typecheck, Portal tests, browser journeys and build", () => {
  const github = { event_name: "workflow_dispatch", ref: "refs/heads/main" };
  for (const [job, commands] of [
    [
      verify,
      [
        "pnpm exec tsc --noEmit -p projects/portal/tsconfig.json",
        "pnpm --dir projects/portal test",
      ],
    ],
    [
      browser,
      ["pnpm --dir projects/portal run browser", "pnpm --dir projects/portal exec cf build"],
    ],
  ] as const) {
    assert.ok(!job["continue-on-error"]);
    for (const command of commands) {
      const step = job.steps.find((step: Step) => step.run === command);
      assert.ok(step, command);
      assert.ok(enabled(step.if, { github }, true), command);
      assert.ok(!step["continue-on-error"], command);
    }
  }
});

test("deployment checks the exact main ref before exposing production secrets", () => {
  const github = { event_name: "workflow_dispatch", ref: "refs/heads/Main" };
  const [guard] = deploy.steps;
  assert.equal(guard.run, 'test "$GITHUB_REF" = "refs/heads/main"');
  assert.equal(guard["working-directory"], ".");
  assert.ok(enabled(guard.if, { github }, true));
  assert.ok(!guard["continue-on-error"]);
  assert.doesNotMatch(JSON.stringify([workflow.env, deploy.env, guard]), /secrets\./);
});

test("the deployment build rejects a Worker not bound to the migration database", (t) => {
  const build = deploy.steps.find((step: Step) => step.run?.includes("pnpm exec cf build"));
  assert.equal(build.env?.PORTAL_DB, `\${{ secrets.PORTAL_DB }}`);
  const [before, after] = build.run.split("pnpm exec cf build");
  assert.match(before, /^test -n "\$PORTAL_DB"$/m);
  const check = after.match(/^\nnode <<'NODE'\n([\s\S]+)\nNODE\s*$/);
  assert.ok(check);

  const cwd = mkdtempSync(join(tmpdir(), "gfmfa-portal-build-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, ".cloudflare/output/v1/workers/default");
  mkdirSync(dir, { recursive: true });
  const env = { PORTAL_DB: "target-db", PORTAL_DOMAIN: "private.example" };
  for (const [DB, status] of [
    [{ type: "d1", id: env.PORTAL_DB }, 0],
    [{ type: "d1" }, 1],
    [{ type: "d1", id: "old-db" }, 1],
    [{ type: "kv", id: env.PORTAL_DB }, 1],
  ] as const) {
    const worker = { env: { DB }, domains: [env.PORTAL_DOMAIN] };
    writeFileSync(join(dir, "worker.config.json"), JSON.stringify(worker));
    const result = spawnSync(process.execPath, [], { cwd, env, input: check[1], encoding: "utf8" });
    assert.equal(result.status, status, JSON.stringify(DB));
    assert.doesNotMatch(result.stdout + result.stderr, /target-db|old-db|private\.example/);
  }
});

test("deployment masks the prepared hostname, gates the build and cleans up on failure", () => {
  const steps: Step[] = deploy.steps;
  function step(pattern: RegExp) {
    const matches = steps.filter(({ run }) => run && pattern.test(run));
    assert.equal(matches.length, 1, String(pattern));
    const [match] = matches;
    assert.ok(match.run);
    return { ...match, run: match.run, position: steps.indexOf(match) };
  }
  const setup = step(/^\s*node\s+operator\.ts\s/m);
  const build = step(/^\s*pnpm exec cf build\b/m);
  const migrate = step(/^\s*pnpm exec cf d1 migrations apply\b/m);
  const publish = step(/^\s*pnpm exec cf deploy\b/m);
  const cleanup = step(/^\s*rm\s/m);
  for (const current of [setup, build, migrate, publish]) {
    assert.ok(enabled(current.if, {}, true));
    assert.ok(!enabled(current.if, {}, false));
    assert.ok(!current["continue-on-error"]);
  }
  assert.ok(setup.position < build.position && build.position < migrate.position);
  assert.equal(migrate.env?.PORTAL_DB, `\${{ secrets.PORTAL_DB }}`);
  assert.ok(migrate.position <= publish.position && publish.position < cleanup.position);
  for (const key of ["PORTAL_CONFIG", "PORTAL_SETTINGS"]) {
    assert.equal(setup.env?.[key], `\${{ secrets.${key} }}`);
    assert.equal(steps.filter((s) => s.env?.[key]).length, 1);
  }
  const outputs = setup.run.match(/^\s*node\s+operator\.ts\s+"([^"]+)"\s+"([^"]+)"/m);
  assert.ok(outputs);
  const [, secretsPath, hostnamePath] = outputs;
  assert.notEqual(secretsPath, hostnamePath);
  const commands = setup.run.split("\n").map((line) => line.trim());
  const prepare = commands.findIndex((line) => line.startsWith("node operator.ts"));
  const read = commands.findIndex(
    (line) => line.match(/^PORTAL_DOMAIN=\$\(cat\s+"([^"]+)"\)$/)?.[1] === hostnamePath,
  );
  const mask = commands.findIndex((line) => /^echo "::add-mask::\$PORTAL_DOMAIN"$/.test(line));
  const expose = commands.findIndex((line) => line.includes("$GITHUB_ENV"));
  assert.ok(prepare >= 0 && prepare < read && read < mask && mask < expose);
  assert.match(commands[expose], /^echo "PORTAL_DOMAIN=\$PORTAL_DOMAIN"\s*>>\s*"\$GITHUB_ENV"$/);
  const guard = step(/^\s*test -n "\$PORTAL_DOMAIN"\s*$/m);
  assert.ok(setup.position < guard.position && guard.position <= build.position);
  assert.ok(enabled(guard.if, {}, true) && !guard["continue-on-error"]);
  if (guard.position === build.position) {
    assert.doesNotMatch(build.run.split('test -n "$PORTAL_DOMAIN"')[0], /cf build/);
  }
  if (migrate.position === publish.position) {
    assert.match(migrate.run, /cf d1 migrations apply\b[\s\S]*\n\s*pnpm exec cf deploy\b/);
  }
  const args = publish.run.match(/^\s*pnpm exec cf deploy\b([^#\n]*)/m)?.[1];
  assert.ok(args);
  assert.match(args, /\s--prebuilt(?:\s|$)/);
  assert.equal(args.match(/\s--secrets-file\s+"([^"]+)"/)?.[1], secretsPath);
  assert.ok(enabled(cleanup.if, {}, true) && enabled(cleanup.if, {}, false));
  assert.match(cleanup.if ?? "", /always\(\)/);
  const removal = cleanup.run.match(/^\s*rm -f (.+)$/m)?.[1];
  for (const path of [secretsPath, hostnamePath]) {
    assert.ok(path.startsWith("$RUNNER_TEMP/"));
    assert.ok(removal?.includes(`"${path}"`));
  }
});
