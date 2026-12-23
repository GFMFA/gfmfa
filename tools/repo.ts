import { runCommitMsg } from "./lib/commit-msg.ts";
import { findRepoRoot, RepoError } from "./lib/git.ts";
import { runPr } from "./lib/pr.ts";
import { runPrePush } from "./lib/pre-push.ts";
import { runTriageLabels } from "./lib/triage-labels.ts";
import { runTests, runVerify } from "./lib/verify.ts";

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "verify":
      if (rest.length && rest.join(" ") !== "--all") throw new RepoError("usage: verify [--all]");
      await runVerify(findRepoRoot(), rest.length ? "all" : "local");
      return 0;
    case "test":
      await runTests(findRepoRoot());
      return 0;
    case "commit-msg":
      return runCommitMsg(rest);
    case "pre-push":
      return await runPrePush(findRepoRoot());
    case "pr":
      return runPr(rest);
    case "triage-labels":
      return runTriageLabels();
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
      process.stderr.write(`error: ${err.message}\n`);
      process.exitCode = err.exitCode;
      return;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`${msg}\n`);
    process.exitCode = 1;
  });
