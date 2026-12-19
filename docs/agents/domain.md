# Domain Docs

How engineering skills consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/adr/`**: read ADRs that touch the area you are about to work in.

If either does not exist yet, **proceed silently**. Do not flag its absence or suggest creating it upfront. The `/domain-modeling` discipline creates `GLOSSARY.md` when the first domain term is resolved and adds ADRs when a hard-to-reverse decision is made.

## File structure

Single-context repo:

```
/
├── GLOSSARY.md
├── docs/adr/
│   └── 0001-monorepo-layout-and-verification-backbone.md
├── projects/
└── tools/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, refactor proposal, hypothesis, or test name), use the term as defined in `GLOSSARY.md` and avoid synonyms it explicitly rejects.

If the concept you need is not in `GLOSSARY.md` yet, either reconsider whether you are inventing unnecessary language or note the gap for `/domain-modeling`.

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0001 (monorepo layout and verification backbone), but worth reopening because…_
