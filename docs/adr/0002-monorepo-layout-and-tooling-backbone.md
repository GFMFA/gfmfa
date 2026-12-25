# Monorepo layout and tooling backbone

GFMFA hosts independent projects in multiple languages while repository checks need standard Markdown and HTML parsers without exposing them to projects. We keep projects as peers under `projects/<name>/` and repository tooling in the private `@gfmfa/tools` workspace under `tools/`, backed by pnpm with `hoist: false`, direct Node TypeScript execution, Biome, and focused pure-JavaScript parsers declared in [tools/package.json](../../tools/package.json).

## Considered Options

- **Zero extra tooling dependencies.** Our earlier monorepo setup limited root `devDependencies` to `@biomejs/biome`, `typescript`, and `@types/node` with no separate tooling package. We dropped this limit because maintaining custom CommonMark and HTML scanners produced recurring edge-case bugs.
- **Parsers in root `devDependencies`.** Node searches ancestor `node_modules` directories, so projects could import direct root dependencies even with `hoist: false`.
- **Separate `apps/*` and `packages/*` trees.** Splitting apps from libraries forces an early classification on unrelated projects.
- **Independent installs without workspaces.** Omitting a workspace manager requires custom dependency management to share TypeScript packages across projects.
- **A monorepo orchestrator or separate ESLint, Prettier, and commitlint stacks.** Extra configuration and dependencies add maintenance overhead before build caching is needed.

## Consequences

- Commands that import third-party parsers, namely `verify` and `pr`, require an installed workspace such as `pnpm install --frozen-lockfile` in CI. `tools/repo.ts` dynamically imports each subcommand so pure-Node commands such as `commit-msg` and `triage-labels` run without installing workspace packages.
- Each Node project declares its own direct dependencies. Relative imports stay within `tools/` or one project, and projects share TypeScript packages through explicit `workspace:*` dependencies.
- Projects without a `package.json` stay outside pnpm and join verification through `projects/<name>/verify.json`.
