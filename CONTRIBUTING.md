# Contributing

## Repository layout

- **Repo tooling**: `tools/` owns repository-wide verification, Git hooks, and GitHub workflow scripts, independent of every project under `projects/`.
- **Projects**: each project lives self-contained under `projects/<name>/`.
  - **TypeScript and JavaScript projects**: add `package.json` declaring every direct dependency explicitly, use `workspace:*` for sibling packages, add `tsconfig.json` for typecheck coverage and `scripts.test` or `verify.json` for tests, run `pnpm install` to update `pnpm-lock.yaml`, and verify with `pnpm run verify`.
  - **Non-Node projects**: omit `package.json`, manage project-local tooling inside the project directory, add `verify.json` defining a `command` argv array executed inside `projects/<name>/`, and wire any required CI setup into `.github/workflows/verify.yml`.

## Verification

- **Local check**: run `pnpm run verify` to check structure and formatting globally and typecheck and test projects changed since HEAD (including untracked files). Shared changes, workspace dependencies, unknown baselines and clean trees run everything. Use `pnpm run verify:all` to force full verification. The `pre-push` hook enforces a clean working tree matching `HEAD` and checks changes from each remote tip to HEAD.
- **CI**: GitHub Actions runs `pnpm run verify:all` on pull requests and pushes to `main`, and runs PR validation on pull requests.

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
