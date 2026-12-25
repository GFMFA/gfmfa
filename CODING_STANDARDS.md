# Coding standards

Enforced mechanical rules live in `biome.json`, `tsconfig.json`, and `tools/`. This document covers engineering judgment that automated checks cannot decide.

## Design

- **Build for real needs**: avoid speculative frameworks or premature shared layers. Extract a shared package under `projects/` only after concrete cross-project reuse exists.
- **Deep modules**: hide real complexity behind small, explicit interfaces instead of splitting logic into thin pass-through files.
- **Project isolation**: keep each project self-contained behind its declared interface so it can evolve or move out of the monorepo cleanly.

## Testing

- **Confidence per unit cost**: write tests to earn confidence in real usage at low maintenance cost. Verify external behavior through public seams against expectations derived from requirements rather than implementation internals, so tests fail on real behavior regressions and survive internal refactoring.
- **Red-to-green slices**: build behavior changes in tight vertical slices. Lock the target behavior with a failing test first, make it pass with minimal code, and keep structural refactoring separate.
- **Fast default loop**: keep default verification tests fast and deterministic; isolate slow or externally coupled checks from the local verification loop.

## Errors and comments

- **Fail directly**: surface unexpected errors instead of swallowing them or inventing silent fallbacks.
- **Rationale-only comments**: let code state what it does; reserve comments for non-obvious invariants, edge constraints, or why a choice was made.
