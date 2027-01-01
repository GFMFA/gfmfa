import { existsSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, posix } from "node:path";
import { checkBoundaries } from "./boundaries.ts";
import { checkDocs, MARKDOWN_EXT_RE } from "./docs.ts";
import {
  type CommandResult,
  gitText,
  isRecord,
  listWorkspaceEntries,
  RepoError,
  runPnpmAsync,
  runTextAsync,
  stripGitEnv,
} from "./git.ts";
import { checkTextBudgets } from "./text-budget.ts";

export interface VerifyTask {
  project?: string;
  label: string;
  run: () => Promise<CommandResult>;
}

function formatFailure(label: string, res: CommandResult): string {
  const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
  return output
    ? `${label} failed:\n${output}`
    : `${label} failed with exit code ${res.returncode}`;
}

export function discoverProjectDirs(repoRoot: string): string[] {
  const projectsRoot = join(repoRoot, "projects");
  if (!existsSync(projectsRoot)) return [];
  return readdirSync(projectsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
}

export function discoverTsConfigs(repoRoot: string): string[] {
  const configs: string[] = [];
  if (existsSync(join(repoRoot, "tsconfig.json"))) {
    configs.push("tsconfig.json");
  }
  for (const name of discoverProjectDirs(repoRoot)) {
    const rel = `projects/${name}/tsconfig.json`;
    if (existsSync(join(repoRoot, rel))) {
      configs.push(rel);
    }
  }
  return configs;
}

function readVerifyManifestCommand(
  projectName: string,
  manifestPath: string,
  changes?: readonly string[],
): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new RepoError(`projects/${projectName}/verify.json is invalid JSON: ${detail}`);
  }
  const location = `projects/${projectName}/verify.json`;
  function list(field: string, value: unknown): string[] {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      !value.every((item) => typeof item === "string" && item.trim())
    ) {
      throw new RepoError(`${location} must define a non-empty "${field}" string array`);
    }
    return value;
  }

  if (!isRecord(parsed)) throw new RepoError(`${location} must be an object`);
  const full = list("command", parsed.command);
  const rule = parsed.whenOnly;
  if (rule === undefined) return full;
  if (!isRecord(rule)) throw new RepoError(`${location} "whenOnly" must be an object`);
  const patterns = list("whenOnly.paths", rule.paths);
  const focused = list("whenOnly.command", rule.command);
  if (!changes?.length || changes.includes("verify.json")) return full;
  return changes.every((file) => patterns.some((pattern) => posix.matchesGlob(file, pattern)))
    ? focused
    : full;
}

function hasPackageTestScript(projectName: string, pkgPath: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new RepoError(`projects/${projectName}/package.json is invalid JSON: ${detail}`);
  }
  if (!isRecord(parsed)) {
    throw new RepoError(`projects/${projectName}/package.json must be a JSON object`);
  }
  if (parsed.scripts === undefined) return false;
  if (!isRecord(parsed.scripts)) {
    throw new RepoError(`projects/${projectName}/package.json "scripts" must be an object`);
  }
  const testScript = parsed.scripts.test;
  if (testScript === undefined) return false;
  if (typeof testScript !== "string" || !testScript.trim()) {
    throw new RepoError(
      `projects/${projectName}/package.json "scripts.test" must be a non-empty string`,
    );
  }
  return true;
}

function runProjectCommand(command: readonly string[], cwd: string): Promise<CommandResult> {
  const env = stripGitEnv();
  const [bin, ...args] = command;
  if (bin === "pnpm") {
    return runPnpmAsync(args, { cwd, env, live: true });
  }
  return runTextAsync(bin, args, { cwd, env, live: true });
}

export function discoverTestTasks(
  repoRoot: string,
  projects?: ImpactScope["projects"],
): VerifyTask[] {
  const tasks: VerifyTask[] = [];
  const toolsTestDir = join(repoRoot, "tools", "test");
  if (existsSync(toolsTestDir)) {
    const testFiles = readdirSync(toolsTestDir)
      .filter((name) => name.endsWith(".test.ts"))
      .sort()
      .map((name) => join("tools", "test", name));
    if (testFiles.length > 0) {
      tasks.push({
        label: "tools tests",
        run: () =>
          runTextAsync(process.execPath, ["--test", ...testFiles], {
            cwd: repoRoot,
            env: stripGitEnv(),
            live: true,
          }),
      });
    }
  }

  for (const name of discoverProjectDirs(repoRoot)) {
    const projectDir = join(repoRoot, "projects", name);
    const verifyManifest = join(projectDir, "verify.json");
    if (existsSync(verifyManifest)) {
      const command = readVerifyManifestCommand(name, verifyManifest, projects?.get(name));
      tasks.push({
        project: name,
        label: `projects/${name}`,
        run: () => runProjectCommand(command, projectDir),
      });
      continue;
    }

    const pkgPath = join(projectDir, "package.json");
    if (!existsSync(pkgPath) || !hasPackageTestScript(name, pkgPath)) {
      throw new RepoError(`projects/${name} must define scripts.test or verify.json`);
    }
    tasks.push({
      project: name,
      label: `projects/${name}`,
      run: () => runProjectCommand(["pnpm", "test"], projectDir),
    });
  }

  return tasks;
}

export async function runTasksConcurrently(tasks: readonly VerifyTask[]): Promise<string[]> {
  if (tasks.length === 0) return [];
  const concurrency = Math.min(4, Math.max(1, availableParallelism()), tasks.length);
  const failures: string[] = [];
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < tasks.length) {
      const index = cursor++;
      const task = tasks[index];
      const start = performance.now();
      console.log(`START: ${task.label}`);
      try {
        const result = await task.run();
        if (result.returncode !== 0) failures[index] = formatFailure(task.label, result);
      } catch (error) {
        failures[index] = `${task.label} failed: ${String(error)}`;
      }
      const stamp = `${task.label} (${((performance.now() - start) / 1000).toFixed(2)}s)`;
      if (failures[index]) console.error(`FAIL: ${stamp}\n${failures[index]}`);
      else console.log(`PASS: ${stamp}`);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const failed = tasks.filter((_, i) => failures[i]);
  if (failed.length > 1)
    console.error(`Failed checks: ${failed.map((task) => task.label).join(", ")}`);
  return failures.filter(Boolean);
}

export async function runTests(repoRoot: string): Promise<void> {
  const tasks = discoverTestTasks(repoRoot);
  const failures = await runTasksConcurrently(tasks);
  if (failures.length > 0) {
    throw new RepoError(failures.join("\n\n"), 1, true);
  }
}

export type Baseline = "all" | "local" | "structural" | { readonly mergeBase: string } | string[];

interface ImpactScope {
  readonly projects: ReadonlyMap<string, readonly string[]>;
  readonly includeTools: boolean;
  readonly docsOnly: boolean;
}

function listChangedFiles(root: string, baseline: Baseline): string[] | undefined {
  if (baseline === "all" || baseline === "structural") return;
  let commands: string[][];
  if (baseline === "local") {
    commands = [
      ["diff", "--no-renames", "--name-only", "-z", "HEAD", "--"],
      ["ls-files", "--others", "--exclude-standard", "-z"],
    ];
  } else if (Array.isArray(baseline)) {
    commands = baseline.map((base) => [
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      "HEAD",
      "--",
    ]);
  } else {
    commands = [
      ["diff", "--no-renames", "--name-only", "-z", `${baseline.mergeBase}...HEAD`, "--"],
    ];
  }
  const files: string[] = [];
  for (const args of commands) {
    const diff = gitText(args, { cwd: root });
    if (diff.returncode !== 0) return;
    files.push(...diff.stdout.split("\0").filter(Boolean));
  }
  return files;
}

function hasWorkspaceDependency(root: string): boolean {
  for (const name of discoverProjectDirs(root)) {
    const pkg = join(root, "projects", name, "package.json");
    if (existsSync(pkg) && readFileSync(pkg, "utf8").includes("workspace:")) return true;
  }
  return false;
}

function impacted(root: string, baseline: Baseline): ImpactScope | undefined {
  const files = listChangedFiles(root, baseline);
  if (!files || files.length === 0 || hasWorkspaceDependency(root)) return;
  const knownProjects = new Set(discoverProjectDirs(root));
  const projects = new Map<string, string[]>();
  let includeTools = false;
  for (const file of files) {
    if (file.startsWith(".github/")) return;
    if (
      MARKDOWN_EXT_RE.test(file) &&
      /^(?:[^/]+$|docs\/|projects\/[^/]+\/(?:docs\/|(?:README|GLOSSARY|AGENTS)\.))/i.test(file)
    )
      continue;
    if (file.startsWith("tools/")) {
      includeTools = true;
      continue;
    }
    const parts = file.split("/");
    if (parts[0] !== "projects" || parts.length < 3 || !knownProjects.has(parts[1] ?? "")) return;
    const paths = projects.get(parts[1]) ?? [];
    paths.push(parts.slice(2).join("/"));
    projects.set(parts[1], paths);
  }
  if (includeTools && projects.size > 0) return;
  return { projects, includeTools, docsOnly: !includeTools && projects.size === 0 };
}

export async function runVerify(repoRoot: string, baseline: Baseline = "local"): Promise<void> {
  const scope = impacted(repoRoot, baseline);
  const entries = listWorkspaceEntries(repoRoot);
  checkTextBudgets(repoRoot, entries);
  checkBoundaries(repoRoot, entries);
  checkDocs(repoRoot, entries);
  const tasks = discoverTestTasks(repoRoot, scope?.projects);
  if (scope?.docsOnly) return;

  const biomeBin = join(repoRoot, "node_modules", "@biomejs", "biome", "bin", "biome");
  const tscBin = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
  const staticTasks: VerifyTask[] = [
    {
      label: "biome check",
      run: () =>
        runTextAsync(process.execPath, [biomeBin, "check", "--error-on-warnings"], {
          cwd: repoRoot,
          env: stripGitEnv(),
        }),
    },
    ...discoverTsConfigs(repoRoot)
      .filter((configPath) => {
        if (!scope) return true;
        if (configPath === "tsconfig.json") return scope.includeTools;
        return scope.projects.has(configPath.split("/")[1] ?? "");
      })
      .map((configPath) => ({
        label: `tsc (${configPath})`,
        run: () =>
          runTextAsync(process.execPath, [tscBin, "--noEmit", "-p", configPath], {
            cwd: repoRoot,
            env: stripGitEnv(),
          }),
      })),
  ];

  const behavioralTasks =
    baseline === "structural"
      ? []
      : tasks.filter((task) => {
          if (!scope) return true;
          return task.project ? scope.projects.has(task.project) : scope.includeTools;
        });

  const allFailures = await runTasksConcurrently([...staticTasks, ...behavioralTasks]);
  if (allFailures.length > 0) {
    throw new RepoError(allFailures.join("\n\n"), 1, true);
  }
}
