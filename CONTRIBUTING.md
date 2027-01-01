# Contributing

## Add a project

Keep each project in `projects/<name>/`. Reserve `tools/` for repository checks, Git hooks and GitHub workflow scripts.

For JavaScript or TypeScript, declare direct dependencies in `package.json`. Use `workspace:*` for sibling packages. Add a `tsconfig.json` and a `test` script, then run `pnpm install` at the root to update the lockfile.

Any project can supply `verify.json` instead of a `test` script. For projects that do not use Node.js, omit `package.json`. Set `command` to an array of arguments that runs in the project directory on the standard CI runner. Put checks that need extra setup in the project's workflow.

Use `whenOnly.command` for a smaller check when every changed project input matches `whenOnly.paths`. Write these globs relative to the project directory. Review them when imports change so changes to shared code run the full command. The root commands `pnpm test` and `pnpm run verify:all` always use the full project command.

## Issues

- **Raw observations**: file uncategorized observations, friction, or open questions as blank issues with objective facts and open questions. Leave categorization and fixes for triage.
- **Structured intake**: file bugs, feature proposals, and engineering tasks with `.github/ISSUE_TEMPLATE/`, which assign native `Bug`, `Feature`, or `Task` issue types. New issues start without a triage state label until a maintainer evaluates them.
- **Acceptance items**: use Markdown task checkboxes in delivery issues only for verifiable acceptance items. Tick each item once you record evidence on the issue.

## Git and pull requests

- **Alignment before delivery**: local fixes and contract-preserving refactors go straight to a pull request. Changes that add user-facing capabilities, introduce or reshape domain concepts, or alter persistent or external contracts align first in an issue. Prefer independent vertical slices over stacked pull requests.
- **Branches**: branch from `main` for short-lived delivery work or off-`main` exploration such as `prototype/*` or `research/*`. Keep `refs/tags/` reserved for releases.
- **Commits and pull request titles**: write a Conventional Commit header in `<type>: <subject>` or `<type>!: <subject>` format using a type from [tools/lib/commit-msg.ts](tools/lib/commit-msg.ts), with no scope, no trailing period, and at most 100 characters. Separate any optional commit body or trailers, such as `Co-authored-by:`, from the subject with a blank line.
- **Pull request body**: complete `## Summary`, `## Evidence`, and `## Merge Danger` from [.github/pull_request_template.md](.github/pull_request_template.md). List any related issues above `## Summary`, one per line, using `Closes #N` only for issues this pull request completes. Match presentation to the change. Attach before and after screenshots or short videos via the GitHub UI or `gh --attach` for visual or interactive changes, draw Mermaid diagrams or compact trees for structural changes, and paste concrete test or command output for logic changes.
- **Local pull request check**: run `node tools/repo.ts pr --body-file <file> --title "<title>"` to check the body and title locally. The `--title` flag is optional.
- **Merging**: non-draft pull request validation checks unticked task items in the closing issue's body and maintainer comments. Keep pull requests in draft while acceptance items remain open, and rerun `Description and evidence` after ticking them. Pull requests squash-merge into `main` with linear history, and contributor pull requests require one maintainer approval. Because GitHub deletes merged branches automatically, retarget open dependent pull requests to a surviving base before merging a lower pull request in a stack. Rebase and push those branches after the squash merge so verification runs again.

## Verification

Run `pnpm run verify` at the root for staged, unstaged and untracked changes. [The verifier](tools/lib/verify.ts) checks file sizes, project boundaries and documentation. Edits confined to recognized documentation paths stop there. Code changes also run Biome and the affected typechecks and tests. A clean tree, an unknown scope or a workspace dependency triggers the full suite.

| To check | Run |
| --- | --- |
| Committed changes since the common ancestor with a branch or commit | `node tools/repo.ts verify --base <ref>` |
| Repository rules, Biome and types without tests | `node tools/repo.ts verify --structural` |
| All projects and repository tools | `pnpm run verify:all` |

[Pre-commit](tools/pre-commit.sh) runs Biome on staged files without rewriting them. It skips Markdown-only commits and defers to pre-push if Biome is missing or tracked files have unstaged edits.

[Pre-push](tools/lib/pre-push.ts) requires a clean working tree and checks that each pushed commit matches `HEAD`. It compares against the previous remote tips. For a single new feature branch on `origin`, it uses the common ancestor with `origin/main`. It runs all checks if it cannot determine the range and skips pushes that only delete refs.

[Review](.github/workflows/pull-request.yml) checks the current title, body and acceptance items in linked closing issues (`Description and evidence`). [CI](.github/workflows/verify.yml) requires every selected check on the proposed merge to pass (`Affected projects`). Editing the title or body starts review immediately. CI waits for any running tests and keeps their result for the same merge and draft status. It runs the checks again if that result is missing or the target branch changes. Pushes to `main` compare against the previous tip.

Use separate path filters for project tests and deployments. Run browser suites when a pull request leaves draft and require them to pass before deployment in the same workflow. Document the checks and release procedure in the project directory.

## Documentation and decisions

- **Executable truth**: source code, schemas, config files, tests, hooks, and workflows own what the system does and mechanically enforces. Reference the owning file directly rather than duplicating volatile implementation details in prose.
- **Living docs**: guides, glossaries, and active ADRs hold settled current truth in one authoritative home, separate from unsettled exploration and specs. Keep repository-root `AGENTS.md` as the sole agent entry, and place project-specific guides in `projects/<name>/README.md` and `projects/<name>/docs/`. Rewrite stale prose in place.
- **ADRs**: keep active ADRs in `docs/adr/` or `projects/<name>/docs/adr/` to explain why active choices hold. Keep each ADR self-contained through canonical glossary terms. When a decision changes, write a new ADR recording the dropped approach in `Considered Options` and delete the superseded ADR.
- **Immutable trace**: Git history, issues, and pull requests hold historical context and are never loaded as active rules.
- **Links**: match each reference format to its resolution boundary.
  - **Live repository files**: use downward, acyclic relative Markdown links in tracked Markdown so `pnpm run verify` checks targets, anchors, and acyclicity. Link to ADR directories such as `docs/adr/` and `projects/<name>/docs/adr/`, never individual ADR files.
  - **GitHub issues and pull requests**: use bare `#N` or `owner/repo#N` inside GitHub issues and pull requests.
  - **Tracker records and historical artifacts in Markdown**: use full GitHub URLs for issues, pull requests, comments, and attachments, and exact commit permalinks for historical files, commits, and archived snapshots.
