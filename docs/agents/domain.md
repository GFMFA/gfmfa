# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **[`GLOSSARY-MAP.md`](../../GLOSSARY-MAP.md)** at the repo root: lists every bounded context and links to its `GLOSSARY.md`. Read each one relevant to the topic.
- **[`docs/adr/`](../adr/)** and **`projects/<name>/docs/adr/`**: read ADRs that touch the area you are about to work in.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill creates a context's `GLOSSARY.md` and registers it in `GLOSSARY-MAP.md` lazily when its first term is resolved, and creates ADRs when decisions actually crystallise.

## File structure

Multi-context repo rooted at `GLOSSARY-MAP.md`:

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
├── projects/
│   └── <name>/
│       ├── GLOSSARY.md
│       └── docs/adr/                  ← context-specific decisions
└── tools/
```

## Use the glossary's vocabulary

When your output names a domain concept (in code, tests, docs, issues, or pull requests), use the term as defined in the relevant `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal. Either you're inventing language the project doesn't use (reconsider), or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts `ADR-<number>` on `<decision>`, but worth reopening because…_
