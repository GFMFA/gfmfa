# Contributing

## Repository layout

- **Repo tooling**: `tools/` owns repository-wide verification, Git hooks, and GitHub workflow scripts, independent of every project under `projects/`.
- **Projects**: each project lives self-contained under `projects/<name>/`.
  - **TypeScript and JavaScript projects**: add `package.json` declaring every direct dependency explicitly, use `workspace:*` for sibling packages, add `tsconfig.json` for typecheck coverage and `scripts.test` or `verify.json` for tests, run `pnpm install` to update `pnpm-lock.yaml`, and verify with `pnpm run verify`.
  - **Non-Node projects**: omit `package.json`, manage project-local tooling inside the project directory, add `verify.json` defining a `command` argv array executed inside `projects/<name>/`, and wire any required CI setup into `.github/workflows/verify.yml`.

## Verification

- **Local edits** — Run `pnpm run verify`. Text budgets, import boundaries, Markdown links and Biome checks cover the repository. Typechecks and tests cover projects with staged, unstaged or untracked changes relative to `HEAD`.
- **Full verification** — Run `pnpm run verify:all` to include repository tooling and every project. Local verification takes this path when any change falls outside a project, the baseline is unavailable, the diff is empty or a project declares a workspace dependency.
- **Push** — For each ref update that publishes a commit, the [pre-push hook](tools/lib/pre-push.ts) requires a clean tree and the checked-out `HEAD` as the new tip. It checks the union of changes from the previous remote tips to `HEAD`. A new branch triggers full verification. Deletion-only pushes skip verification.
- **CI** — The [verification workflow](.github/workflows/verify.yml) runs full verification, the Portal browser suite and a Cloudflare build on pull requests and pushes to `main`. For pull request validation and the draft exemption, see [Issues and pull requests](#issues-and-pull-requests). For live provider acceptance and production release conditions, follow the [Portal operator guide](projects/portal/docs/operations.md).

## Issues and pull requests

- **Issues**: file bugs, feature proposals, and engineering tasks with the repository issue forms, which assign native `Bug`, `Feature`, or `Task` issue types. Use blank issues for specs or open discussions. Use Markdown task checkboxes in delivery issues only for verifiable acceptance items.
- **Branches and commits**: branch from `main` for short-lived work; follow the single-line Conventional Commit format enforced by `.githooks/commit-msg` on both commits and PR titles.
- **Pull requests**: complete every section of `.github/pull_request_template.md`. Non-draft PR validation checks unticked task items in the closing issue's body and maintainer comments; keep PRs in draft while acceptance items remain open, and re-run the `pull-request` check after ticking them. Pull requests squash-merge into `main` with linear history; contributor PRs require one maintainer approval.

## Documentation and decisions

- **Live documents**: keep one authoritative owner per fact, link downward to detail, and rewrite stale documents in place rather than appending patches.
- **ADRs**: add an ADR in `docs/adr/` or `projects/<name>/docs/adr/` only for hard-to-reverse, non-obvious trade-offs after the decision is implemented. When a newer decision replaces an old one, record the superseded approach under `Considered Options` in the new ADR and delete the old file.
- **Links**: match each reference format to its resolution boundary.
  - **Live repository files**: use relative paths in tracked Markdown so links stay valid across branches and pass `pnpm run verify`.
  - **GitHub tracker surfaces**: use bare `#N` or `owner/repo#N` inside issues and pull requests.
  - **Tracker records and historical snapshots in Markdown**: use full GitHub URLs for issues, pull requests, comments, and attachments, and exact commit permalinks for historical files.
