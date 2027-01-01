import { findRepoRoot, RepoError } from "./lib/git.ts";
import type { Baseline } from "./lib/verify.ts";

function parseVerifyBaseline(args: readonly string[]): Baseline {
  if (args.length === 0) return "local";
  if (args.length === 1 && args[0] === "--all") return "all";
  if (args.length === 1 && args[0] === "--structural") return "structural";
  if (args.length === 2 && args[0] === "--base" && args[1]?.trim()) {
    return { mergeBase: args[1] };
  }
  throw new RepoError("usage: node tools/repo.ts verify [--all|--structural|--base <ref>]", 2);
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "verify": {
      const { runVerify } = await import("./lib/verify.ts");
      await runVerify(findRepoRoot(), parseVerifyBaseline(rest));
      return 0;
    }
    case "test": {
      const { runTests } = await import("./lib/verify.ts");
      await runTests(findRepoRoot());
      return 0;
    }
    case "commit-msg": {
      const { runCommitMsg } = await import("./lib/commit-msg.ts");
      return runCommitMsg(rest);
    }
    case "pre-push": {
      const { runPrePush } = await import("./lib/pre-push.ts");
      return await runPrePush(findRepoRoot(), undefined, undefined, rest[0]);
    }
    case "pr": {
      const { runPr } = await import("./lib/pr.ts");
      return runPr(rest);
    }
    case "triage-labels": {
      const { runTriageLabels } = await import("./lib/triage-labels.ts");
      return runTriageLabels();
    }
    default:
      throw new RepoError(
        "usage: node tools/repo.ts <verify|test|commit-msg|pre-push|pr|triage-labels>",
        2,
      );
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    if (err instanceof RepoError) {
      if (!err.reported) process.stderr.write(`error: ${err.message}\n`);
      process.exitCode = err.exitCode;
      return;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`${msg}\n`);
    process.exitCode = 1;
  });
