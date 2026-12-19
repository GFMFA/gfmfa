# Contributing

## Repository layout

- **Repo tooling (`tools/`)**: owns repository-wide verification, Git hooks, and GitHub workflow scripts; stays independent of every project under `projects/`.
- **Projects (`projects/<name>/`)**: each project lives self-contained in its own directory.
  - **TypeScript / JavaScript projects**: add `projects/<name>/package.json` (declaring all direct dependencies explicitly, using `workspace:*` for sibling packages), add `projects/<name>/tsconfig.json` for typecheck coverage and `scripts.test` (or `verify.json`) for tests, run `pnpm install` to update `pnpm-lock.yaml`, and verify with `pnpm run verify`.
  - **Non-Node projects**: omit `package.json`, manage project-local tooling inside `projects/<name>/`, add `projects/<name>/verify.json` (`{"command": ["<bin>", "..."]}`, executed inside `projects/<name>/`), and add any required CI setup to `.github/workflows/verify.yml`.

## Verification

- **Local check**: run `pnpm run verify` to execute static checks (Biome, `tsc --noEmit` across the root and every `projects/*/tsconfig.json`, owned text budgets, and import boundaries) and tests. The `pre-push` hook requires a clean working tree matching `HEAD` and runs `pnpm run verify`.
- **CI**: GitHub Actions runs `pnpm run verify` on pull requests and pushes to `main`, and runs PR validation on pull requests.

## Issues and pull requests

- **Issues**: file bugs and feature proposals with the repository issue forms, and use blank issues for specs or open discussions. Use Markdown task checkboxes (`- [ ]`) in delivery issues only for verifiable acceptance items.
- **Branches and commits**: branch from `main` for short-lived work. Keep every commit message and PR title as a single-line Conventional Commit without scope (`<type>: <subject>`, no trailing period, at most 100 characters).
- **Pull requests**: fill every PR template section (`## Summary`, `## Evidence`, `## Merge Danger`). Non-draft PR validation checks unticked `- [ ]` tasks in the closing issue's body and maintainer comments; keep PRs in draft while acceptance items remain open, and re-run the `pull-request` check after ticking them. Pull requests squash-merge into `main` with linear history; contributor PRs require one maintainer approval.

## Documentation and decisions

- **Live documents**: keep one authoritative owner per fact, link downward to detail, and rewrite stale documents in place rather than appending patches.
- **ADRs**: add an ADR in `docs/adr/` only for hard-to-reverse, non-obvious trade-offs after the decision is implemented. When a newer decision replaces an old one, record the superseded approach under `Considered Options` in the new ADR and delete the old file.
