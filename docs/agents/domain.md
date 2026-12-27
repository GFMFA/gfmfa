# Domain docs

How engineering skills consume this repository's domain documentation when exploring the codebase.

## Before exploring, read these

- **[`GLOSSARY-MAP.md`](../../GLOSSARY-MAP.md)**: read the root map to find every bounded context and each relevant `GLOSSARY.md`.
- **[`docs/adr/`](../adr/)** and **`projects/<name>/docs/adr/`**: read active ADRs that touch the area you are about to work in.

If any of these files or directories do not exist, proceed silently and leave creation and updates to `/domain-modeling`.

## File structure

Multi-context repository rooted at `GLOSSARY-MAP.md`:

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
└── projects/
    └── <name>/
        ├── GLOSSARY.md
        └── docs/adr/                  ← context-specific decisions
```

## Use the glossary's vocabulary

When code, tests, docs, issues, or pull requests name a domain concept, use the canonical term from the relevant `GLOSSARY.md` instead of avoided synonyms.

When a needed concept is missing from the glossary, reconsider whether you are inventing project vocabulary or note the gap for `/domain-modeling`.

## Flag ADR conflicts

When proposed work contradicts an existing ADR, surface the conflict explicitly instead of silently overriding it:

> _Contradicts `ADR-<number>` on `<decision>`, but worth reopening because…_
