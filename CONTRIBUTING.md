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

- **Local edits**: run `pnpm run verify`. Text budgets, import boundaries, Markdown links, and Biome checks cover the repository. Typechecks and tests cover projects with staged, unstaged, or untracked changes relative to `HEAD`. Run `node tools/repo.ts verify --structural` for structural checks alone.
- **Full verification**: run `pnpm run verify:all` to include repository tooling and every project. Local verification takes this path when a change falls outside a project, the baseline is unavailable, the diff is empty, or a project declares a workspace dependency.
- **Push**: the [pre-push hook](tools/lib/pre-push.ts) requires a clean tree and the checked-out `HEAD` as the new tip of every ref that publishes a commit. It checks the union of changes from the previous remote tips to `HEAD`. New branches trigger full verification. Deletion-only pushes skip verification.
- **Continuous integration**: both required checks run when you open a pull request, reopen it, or push to its branch. [`pull-request`](.github/workflows/pull-request.yml) checks the pull request title, body, and closing-issue task items, and [`verify`](.github/workflows/verify.yml) runs `pnpm run verify:all`. Changing a pull request's title, body, or draft state reruns only `pull-request`. Every push to `main` runs `verify`.
- **Project workflows**: scope specialized checks and deployments to changes in the project, its shared inputs, or its workflow file. Gate deployment on checks in the same workflow. Document project-specific checks and release procedures inside `projects/<name>/`.

## Documentation and decisions

- **Executable truth**: source code, schemas, config files, tests, hooks, and workflows own what the system does and mechanically enforces. Reference the owning file directly rather than duplicating volatile implementation details in prose.
- **Living docs**: guides, glossaries, and active ADRs state current truth in one authoritative home. Keep repository-root `AGENTS.md` as the sole agent progressive-disclosure entry, place project-specific guides in `projects/<name>/README.md` and `projects/<name>/docs/`, update live documents in place when truth changes, keep one-off migration history out of them, keep tracked Markdown links strictly downward and acyclic, and link to ADR directories such as `docs/adr/` and `projects/<name>/docs/adr/` rather than individual ADR files.
- **ADRs**: record hard-to-reverse, non-obvious trade-offs in `docs/adr/` or `projects/<name>/docs/adr/` to explain why an active choice holds. When a newer decision replaces an old one, record the superseded approach under `Considered Options` in the new ADR and delete the old file.
- **Immutable trace**: Git history, issues, and pull requests hold historical context and one-off transition notes rather than active rules.
- **Links**: match each reference format to its resolution boundary.
  - **Live repository files**: use relative paths in tracked Markdown so links stay valid across branches and pass `pnpm run verify`.
  - **GitHub issues and pull requests**: use bare `#N` or `owner/repo#N` inside GitHub issues and pull requests.
  - **Tracker records and historical snapshots in Markdown**: use full GitHub URLs for issues, pull requests, comments, and attachments, and exact commit permalinks for historical files.
