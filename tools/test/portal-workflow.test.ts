import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(new URL("../../.github/workflows/portal.yml", import.meta.url), "utf8"),
);
const { deploy, browser, "portal-verify": verify } = workflow.jobs;

function enabled(condition: string | undefined, context: object, success: boolean) {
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
  return evaluator.evaluate().coerceString() === "true";
}

test("Portal releases require main, a supported event, approval and two successful checks", () => {
  assert.ok("workflow_dispatch" in workflow.on);
  assert.ok("pull_request" in workflow.on);
  assert.ok(workflow.on.push.branches.includes("main"));
  assert.ok(workflow.on.push.paths.includes("projects/portal/**"));
  assert.deepEqual(new Set(deploy.needs), new Set(["portal-verify", "browser"]));
  const results = ["success", "failure", "skipped", "cancelled"];
  for (const event_name of ["push", "workflow_dispatch", "pull_request"]) {
    for (const ref of ["refs/heads/main", "refs/heads/topic", "refs/pull/1/merge"]) {
      for (const PORTAL_DEPLOY of ["true", "false", ""]) {
        const context = { github: { event_name, ref }, vars: { PORTAL_DEPLOY } };
        const release = ref === "refs/heads/main" && event_name !== "pull_request";
        if (release || (event_name === "pull_request" && ref === "refs/pull/1/merge")) {
          assert.ok(enabled(verify.if, context, true));
          assert.ok(enabled(browser.if, context, true));
        }
        for (const check of results) {
          for (const journey of results) {
            const needs = { "portal-verify": { result: check }, browser: { result: journey } };
            const passed = check === "success" && journey === "success";
            assert.equal(
              enabled(deploy.if, { ...context, needs }, passed),
              release && PORTAL_DEPLOY === "true" && passed,
              JSON.stringify({ ...context, needs }),
            );
          }
        }
      }
    }
  }
});

type Step = {
  run?: string;
  if?: string;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
};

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
