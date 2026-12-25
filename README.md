# gfmfa

Organization monorepo for GFMFA. TypeScript is the primary language, with support for projects in other languages.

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

- [CONTRIBUTING.md](CONTRIBUTING.md) for project layout, verification rules, issues, and pull requests.
- [CODING_STANDARDS.md](CODING_STANDARDS.md) for engineering and testing principles.
- [GLOSSARY-MAP.md](GLOSSARY-MAP.md) for domain contexts and canonical terminology.
