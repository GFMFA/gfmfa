# gfmfa

This repository is GFMFA's organization monorepo. TypeScript is the primary language, and the repository also supports projects in other languages.

## Structure

- `projects/<name>/` holds independent organization projects, including [Portal](projects/portal/README.md).
- `tools/` holds repository verification, Git hooks, and GitHub workflow checks.
- [docs/adr/](docs/adr/) holds repository-wide architectural decision records.

## Getting started

Install Node.js `>= 22.19` and `pnpm`, then install dependencies and run repository verification:

```sh
pnpm install
pnpm run verify
```

`pnpm install` installs workspace dependencies and sets `.githooks` as the repository Git hook path.

## Guides

- [CONTRIBUTING.md](CONTRIBUTING.md) covers project layout, verification rules, issues, and pull requests.
- [CODING_STANDARDS.md](CODING_STANDARDS.md) covers engineering and testing principles.
- [GLOSSARY-MAP.md](GLOSSARY-MAP.md) lists domain contexts and canonical terminology.
