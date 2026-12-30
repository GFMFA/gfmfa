# Whole-app shell topology and three-tier read projections

Designing views around individual screens creates disappearing navigation chrome, inconsistent mobile containers, and duplicated data models. HQ defines two application shells across all screens: a standalone unauthenticated focus shell and one persistent authenticated app shell. Three independent read-side projection tiers sit over flat storage for **Drive** list and grid views, **Post** discussion, gallery, and table views, and automatic visual packing of adjacent homogeneous **Blocks**, backed by one revocation and draft-protection contract.

## Considered Options

- **Screen-specific shells or a mobile bottom tab bar pairing Spaces with Drive.** Treating **Space** and **Drive** as sibling mobile tabs breaks the single-owner **Space** hierarchy, and dropping desktop **Space** navigation breaks spatial continuity.
- **Stored layout-container Blocks or strict single-row rendering for every Block.** Stored containers complicate authoring, while single-row rendering stretches multi-photo replies across several screens.
- **Separate photo-reference records or modal authoring modes for Gallery and Table Post views.** Duplicates the built-in **Block** model and hides it behind unnecessary composer mode switches.
- **Multi-view switchers on every list screen.** Adds clutter that does not aid scanning in a 10 to 100 **Member** **Organization**.

## Consequences

- Shell continuity and full-page mobile transitions are structural invariants, while visual tokens, iconography, and motion remain reversible UI choices.
- Gallery and Table **Post** views project live **Attachment** and **Reference** **Blocks** from the same modeless composer with zero parallel schema, while keeping the opening **Entry** anchored above the view switcher.
- Mid-session **Space** archival or **Post** lock preserves open unsaved drafts for copying, whereas mid-session access revocation overrides draft retention and clears local drafts and private **Space** state immediately.
- Every screen uses Simplified Chinese domain terms aligned with [the HQ glossary](../../GLOSSARY.md), and cross-**Space** copying stays limited to individual **Files** and **Attachments** rather than whole **Folders**.
