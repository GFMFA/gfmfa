# gfmfa

Organization monorepo for GFMFA. TypeScript is the primary language, with support for projects in other languages.

## Structure

- `projects/<name>/` contains independent organization projects, starting with [Portal](projects/portal/README.md).
- `tools/` contains repository verification, Git hooks, and GitHub workflow checks.
- `docs/adr/` contains repository-wide architectural decision records.

## Getting started

Install Node.js `>= 22.19` and `pnpm`, then install dependencies and run repository verification:

```sh
pnpm install
pnpm run verify
```

`pnpm install` installs workspace dependencies and sets `.githooks` as the repository Git hook path.

## Further reading

- [Portal](projects/portal/README.md) for the collaboration workspace architecture and local checks.
- [CONTRIBUTING.md](CONTRIBUTING.md) for project layout, verification rules, issues, and pull requests.
- [CODING_STANDARDS.md](CODING_STANDARDS.md) for engineering and testing principles.
- [GLOSSARY-MAP.md](GLOSSARY-MAP.md) for domain contexts and canonical terminology.
