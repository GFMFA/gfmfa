# Contributing

## Repository layout

- **Repo tooling**: `tools/` owns repository-wide verification, Git hooks, and GitHub workflow scripts, independent of every project under `projects/`.
- **Projects**: each project lives self-contained under `projects/<name>/`.
  - **TypeScript and JavaScript projects**: add `package.json` declaring every direct dependency explicitly, use `workspace:*` for sibling packages, add `tsconfig.json` for typecheck coverage and `scripts.test` or `verify.json` for tests, run `pnpm install` to update `pnpm-lock.yaml`, and verify with `pnpm run verify`.
  - **Non-Node projects**: omit `package.json` and manage tooling inside the project. Define a `command` argument array in `verify.json` that runs from `projects/<name>/` on the standard CI runner. Put checks that need extra setup in the project workflow.

## Verification

- **Local edits**: run `pnpm run verify`. Text budgets, import boundaries, Markdown links, and Biome checks cover the repository. Typechecks and tests cover projects with staged, unstaged, or untracked changes relative to `HEAD`.
- **Full verification**: run `pnpm run verify:all` to include repository tooling and every project. Local verification takes this path when a change falls outside a project, the baseline is unavailable, the diff is empty, or a project declares a workspace dependency.
- **Push**: the [pre-push hook](tools/lib/pre-push.ts) requires a clean tree and the checked-out `HEAD` as the new tip of every ref that publishes a commit. It checks the union of changes from the previous remote tips to `HEAD`. New branches trigger full verification. Deletion-only pushes skip verification.

### Continuous integration

- **Repository gates**: both required checks run when you open a PR, reopen it, or push to its branch. [`pull-request`](.github/workflows/pull-request.yml) checks the [head branch, title, and body](#git-workflow) and [`verify`](.github/workflows/verify.yml) runs `pnpm run verify:all`. Changing a PR's title, body, or base branch, or marking it ready for review, reruns only `pull-request`. Every push to `main` runs `verify`.
- **Project workflows**: scope specialized checks and deployments to changes in the project, its shared inputs, or its workflow file. Gate deployment on checks in the same workflow. Document project-specific checks and release procedures inside `projects/<name>/`.

## Issues

- **Types and tasks**: file bugs, feature proposals, and engineering tasks with the repository issue forms, which assign native `Bug`, `Feature`, or `Task` issue types. Use blank issues for specs or open discussions. Use Markdown task checkboxes in delivery issues only for verifiable acceptance items.

## Git workflow

Branches, commits, and pull request titles share the Conventional Commit types defined in [tools/lib/commit-msg.ts](tools/lib/commit-msg.ts).

- **Branches**: branch from `main` for short-lived work. Name each working branch `<type>/<topic>`, with a short topic of lowercase ASCII letters and digits separated by single hyphens. The pre-push hook checks every destination branch except `main` and skips deletions.
- **Commits and PR titles**: write a single-line Conventional Commit in `<type>: <subject>` format, or `<type>!: <subject>` for a breaking change. Omit the scope and trailing period, and keep the line within 100 characters.
- **Local PR check**: run `node tools/repo.ts pr --body-file <file> --branch <branch> --title "<title>"` to check the body, head branch, and title together. Both `--branch` and `--title` are optional locally.
- **Pull requests**: complete every section of [.github/pull_request_template.md](.github/pull_request_template.md). Non-draft PR validation checks unticked task items in the closing issue's body and maintainer comments; keep PRs in draft while acceptance items remain open, and re-run the `pull-request` check after ticking them. Pull requests squash-merge into `main` with linear history; contributor PRs require one maintainer approval. Because GitHub automatically deletes merged branches, retarget open dependent PRs to a surviving base before merging a lower PR in a stack, then rebase and push their branches after the squash merge so full verification runs again.

## Documentation and decisions

- **Code facts**: source code, schemas, config files, tests, and workflows own what the system does and mechanically enforces. Reference the owning file directly rather than duplicating volatile implementation details in prose.
- **Live documents**: guides, glossaries, and runbooks state current truth in one authoritative home. Keep `AGENTS.md` at the repository root as the sole agent progressive-disclosure entry, and place project-specific guides in `projects/<name>/README.md` and `projects/<name>/docs/`. Update live documents in place when current truth changes, keep one-off migration or version history out of them, keep document navigation pointers strictly one-way toward more specific docs, and route readers to ADR directories rather than individual ADRs.
- **ADRs**: record hard-to-reverse, non-obvious trade-offs in `docs/adr/` or `projects/<name>/docs/adr/` to explain why an active choice holds. When a newer decision replaces an old one, record the superseded approach under `Considered Options` in the new ADR and delete the old file.
- **Historical records**: Git history, issues, and pull requests hold past context and one-off transition notes rather than active conventions.
- **Links**: match each reference format to its resolution boundary.
  - **Live repository files**: use relative paths in tracked Markdown so links stay valid across branches and pass `pnpm run verify`.
  - **GitHub issues and pull requests**: use bare `#N` or `owner/repo#N` inside GitHub issues and pull requests.
  - **Tracker records and historical snapshots in Markdown**: use full GitHub URLs for issues, pull requests, comments, and attachments, and exact commit permalinks for historical files.
