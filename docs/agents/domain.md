# Domain Docs

How engineering skills consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY-MAP.md`** at the repo root: lists every bounded context and links to its `GLOSSARY.md`. Read each glossary relevant to the topic.
- **`docs/adr/`** and **`projects/<name>/docs/adr/`**: read architectural decision records that touch the area you are about to work in.

If any target file does not exist yet, **proceed silently**. Do not flag its absence or suggest creating it upfront. `/domain-modeling` creates a context's `GLOSSARY.md` and registers it in `GLOSSARY-MAP.md` when its first domain term is resolved, and records ADRs under the rules in [CONTRIBUTING.md](../../CONTRIBUTING.md#documentation-and-decisions).

## File structure

Multi-context layout rooted at `GLOSSARY-MAP.md`:

```
/
├── GLOSSARY-MAP.md
├── docs/adr/
├── projects/
│   └── <name>/
│       ├── GLOSSARY.md
│       └── docs/adr/
└── tools/
```

## Use the glossary's vocabulary

When naming a domain concept in code, tests, docs, issues, or pull requests, use the canonical term from the relevant `GLOSSARY.md` and avoid synonyms it rejects.

If a needed concept is missing from the glossary, reconsider whether new vocabulary is warranted or note the gap for `/domain-modeling`.

## Flag ADR conflicts

If your output contradicts an existing ADR, surface the conflict explicitly rather than silently overriding it:

> _Contradicts [ADR-0002](../adr/0002-monorepo-layout-and-tooling-backbone.md) on monorepo layout and tooling backbone, but worth reopening because…_
