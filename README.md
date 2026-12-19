# gfmfa

Organization monorepo for GFMFA, primary language TypeScript with polyglot project support.

## Layout

- `projects/<name>/` — independent organization projects (apps, libraries, tools, or non-TypeScript work)
- `tools/` — repository-level verification, Git hooks, and GitHub automation
- `docs/adr/` — architectural decision records

## Getting started

Prerequisites: Node.js `>= 22.19` and `pnpm`.

```sh
pnpm install
pnpm run verify
```

`pnpm install` installs workspace dependencies and wires `.githooks` as the repository hook path.

## Guides

- [CONTRIBUTING.md](CONTRIBUTING.md) — project layout, verification contract, issues, and pull requests
- [CODING_STANDARDS.md](CODING_STANDARDS.md) — engineering and testing principles
