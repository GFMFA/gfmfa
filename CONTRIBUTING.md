# Contributing

## Repository layout

- **Repository tooling**: `tools/` owns repository-wide verification, Git hooks, and GitHub workflow scripts, independent of every project under `projects/`.
- **Projects**: each project lives self-contained under `projects/<name>/`.
  - **TypeScript and JavaScript projects**: add `package.json` declaring every direct dependency explicitly, use `workspace:*` for sibling packages, add `tsconfig.json` for typecheck coverage and `scripts.test` or `verify.json` for tests, run `pnpm install` to update `pnpm-lock.yaml`, and verify with `pnpm run verify`.
  - **Non-Node projects**: omit `package.json` and manage tooling inside the project. Define a `command` argument array in `verify.json` that runs from `projects/<name>/` on the standard CI runner. Put checks that need extra setup in the project workflow.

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
- **Merging**: non-draft pull request validation checks unticked task items in the closing issue's body and maintainer comments. Keep pull requests in draft while acceptance items remain open, and rerun `pull-request` after ticking them. Pull requests squash-merge into `main` with linear history, and contributor pull requests require one maintainer approval. Because GitHub deletes merged branches automatically, retarget open dependent pull requests to a surviving base before merging a lower pull request in a stack. Rebase and push those branches after the squash merge so full verification runs again.

## Verification

- **Local edits**: run `pnpm run verify`. Text budgets, import boundaries, Markdown links, and Biome checks cover the repository. Typechecks and behavioral suites follow fail-closed impacted scoping: Markdown-only changes outside `.github/` run structural checks and all typechecks; `tools/`-only changes run `tools/` typecheck and tests; project-only changes run impacted projects' typechecks and tests. Run `node tools/repo.ts verify --structural` for structural checks alone, or `node tools/repo.ts verify --base <ref>` to scope against a commit or branch.
- **Full verification**: run `pnpm run verify:all` to include repository tooling and every project. Impacted verification falls back to this path when a change touches `.github/` or shared root files, the baseline is unavailable, the diff is empty, or a project declares a workspace dependency.
- **Push**: the [pre-push hook](tools/lib/pre-push.ts) requires a clean tree and the checked-out `HEAD` as the new tip of every ref that publishes a commit. It checks the union of changes from the previous remote tips to `HEAD`. New branches trigger full verification. Deletion-only pushes skip verification.
- **Continuous integration**: both required checks run when you open a pull request, reopen it, or push to its branch. [`pull-request`](.github/workflows/pull-request.yml) checks the pull request title, body, and closing-issue task items, and [`verify`](.github/workflows/verify.yml) runs impacted verification (`--base`) on pull requests and `pnpm run verify:all` on every push to `main`. Changing a pull request's title, body, or draft state reruns only `pull-request`.
- **Project workflows**: scope specialized checks and deployments to changes in the project's runtime or browser test inputs, its shared inputs, or its workflow file. Skip heavy browser suites on draft pull requests until marked ready for review, and gate deployment on checks in the same workflow. Document project-specific checks and release procedures inside `projects/<name>/`.

## Documentation and decisions

- **Executable truth**: source code, schemas, config files, tests, hooks, and workflows own what the system does and mechanically enforces. Reference the owning file directly rather than duplicating volatile implementation details in prose.
- **Living docs**: guides, glossaries, and active ADRs hold settled current truth in one authoritative home, separate from unsettled exploration and specs. Keep repository-root `AGENTS.md` as the sole agent entry, and place project-specific guides in `projects/<name>/README.md` and `projects/<name>/docs/`. Rewrite stale prose in place.
- **ADRs**: keep active ADRs in `docs/adr/` or `projects/<name>/docs/adr/` to explain why active choices hold. Keep each ADR self-contained through canonical glossary terms. When a decision changes, write a new ADR recording the dropped approach in `Considered Options` and delete the superseded ADR.
- **Immutable trace**: Git history, issues, and pull requests hold historical context and are never loaded as active rules.
- **Links**: match each reference format to its resolution boundary.
  - **Live repository files**: use downward, acyclic relative Markdown links in tracked Markdown so `pnpm run verify` checks targets, anchors, and acyclicity. Link to ADR directories such as `docs/adr/` and `projects/<name>/docs/adr/`, never individual ADR files.
  - **GitHub issues and pull requests**: use bare `#N` or `owner/repo#N` inside GitHub issues and pull requests.
  - **Tracker records and historical artifacts in Markdown**: use full GitHub URLs for issues, pull requests, comments, and attachments, and exact commit permalinks for historical files, commits, and archived snapshots.
