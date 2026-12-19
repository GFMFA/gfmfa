# Monorepo Layout and Verification Backbone

GFMFA hosts diverse organization projects in one repository—primarily TypeScript, without excluding other languages. We place all projects as peers under `projects/<name>/` and all repository-level tooling under `tools/`, backed by `pnpm` workspaces, zero-build native Node TypeScript (`>= 22.19`), and Biome.

## Considered Options

- **`apps/*` + `packages/*` split**: standard for single-product web monorepos, but forces premature classification for general-purpose organization work (CLIs, experiments, non-TypeScript tools, or standalone sites) that does not fit cleanly into an app-versus-library split.
- **Independent per-project installs without workspaces**: avoids a workspace manager, but makes sharing TypeScript libraries across projects awkward and shifts dependency isolation entirely onto custom scripts.
- **Heavy monorepo orchestrators or separate ESLint/Prettier/commitlint stacks**: adds configuration and dependency surface before multi-project build caching is needed.

## Consequences

- `pnpm-workspace.yaml` targets `projects/*`: directories with a `package.json` join the workspace where `pnpm` prevents undeclared access to transitive and sibling-project dependencies (projects still declare their own direct dependencies explicitly), while non-Node projects without a `package.json` are silently ignored by `pnpm` and opt into `pnpm run verify` through `projects/<name>/verify.json`.
- `tools/` runs directly on Node without a build step, keeping root `devDependencies` limited to `@biomejs/biome`, `typescript`, and `@types/node`.
- Relative imports may not escape `tools/` or any `projects/<name>/` directory; cross-project TypeScript reuse happens only through explicit `workspace:*` dependencies.
