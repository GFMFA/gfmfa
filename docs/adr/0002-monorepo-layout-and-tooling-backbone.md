# Monorepo Layout and Tooling Backbone

## Problem

GFMFA hosts independent projects in multiple languages. Repository checks need reliable parsers for formats such as Markdown without making those libraries available to projects that do not declare them.

## Decision

Keep projects as peers under `projects/<name>/` and repository tooling in the private `@gfmfa/tools` workspace under `tools/`. Use pnpm with `hoist: false`, run TypeScript directly on Node, and use Biome for formatting and linting. Declare focused, pure-JavaScript parsers in [tools/package.json](../../tools/package.json).

## Considered Options

- **No additional tooling dependencies**: limiting root `devDependencies` to `@biomejs/biome`, `typescript`, and `@types/node` and allowing no separate tooling dependencies kept setup small but required maintaining custom parsers.
- **Parsers in root `devDependencies`**: Node searches ancestor `node_modules` directories, so projects could import direct root dependencies even with `hoist: false`.
- **Separate `apps/*` and `packages/*` trees**: this forces an early application or library classification on unrelated projects.
- **Independent installs without workspaces**: sharing TypeScript libraries would require custom dependency management.
- **A monorepo orchestrator or separate ESLint, Prettier and commitlint stacks**: the extra configuration and dependencies would precede a need for build caching or specialized checks.

## Consequences

- Local hooks and every workflow that runs the repository CLI need an installed workspace. CI uses `pnpm install --frozen-lockfile`.
- Each Node project declares its own direct dependencies. Relative imports stay within `tools/` or one project. Projects share TypeScript packages through explicit `workspace:*` dependencies.
- Projects without a `package.json` stay outside pnpm and can join verification through `projects/<name>/verify.json`.
