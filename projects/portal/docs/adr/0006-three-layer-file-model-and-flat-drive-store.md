# Three-layer file model and flat Google Drive store

Coupling Google Drive folders to Portal's Library hierarchy made routine file organization fragile and forced expensive cross-system cleanup. Portal separates physical bytes stored flat under one Google Drive root directory, immutable logical Assets tracked in D1, and Library Folders and Library Entries owned purely by D1, reserving physical byte removal for explicit admin purges.

## Considered Options

- **Mirrored Google Drive folder trees with scheduled full-repository garbage collection.** Our earlier Portal design mirrored Folders, moves, and trash state into Google Drive. We dropped it because it required multi-state recovery, empty-folder sweeps, and periodic full-repository GitHub crawls to infer unreferenced files.
- **Store Folder placement and trash state directly on Assets.** Coupling Library state to Asset records makes routine Library cleanup risk breaking active threads and Member avatars.

## Consequences

- Creating, renaming, moving, trashing, restoring, and emptying Library Entries execute as immediate D1 transactions with zero Google Drive mutations.
- Trashing or emptying a Library Entry leaves the underlying Asset live for Contributions, avatars, and other Library Entries; only an explicit admin purge deletes physical bytes, and interrupted purges converge forward rather than reviving deleted Assets.
- Scheduled maintenance verifies Drive state before pruning abandoned upload sessions.
