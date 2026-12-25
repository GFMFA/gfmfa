# Three-layer file model and flat Google Drive store

Portal separates physical file bytes (stored flat inside one Google Drive root directory), immutable logical Assets (tracked in D1 with permanent `/assets/:id` URLs), and the Library hierarchy (Folders and Library Entries stored purely in D1). Trashing or emptying a Library Entry removes only the catalog placement while leaving the underlying Asset live for Contributions, avatars, and other Library Entries; physical byte removal requires an explicit admin purge.

## Considered Options

- **Mirrored Google Drive folder trees with scheduled full-repository garbage collection (superseded ADR-0003).** Mirroring Folders, file moves, and trash state into Google Drive required a nine-state recovery machine, Drive empty-folder sweeps, and periodic full-repository GitHub crawls to infer unreferenced files.
- **Store Folder placement and trash state directly on Assets.** Coupling Library state to Asset records makes routine Library cleanup risk breaking active threads and Member avatars.

## Consequences

- Creating, renaming, moving, trashing, restoring, and emptying Library Entries execute as immediate D1 transactions with zero Google Drive mutations.
- Scheduled maintenance removes only expired incomplete upload sessions past seven days (after checking `appProperties.portalId`) and converges interrupted explicit admin purges forward to `purged`.
- Keeping Asset identity separate from Library placement allows additional reuse views (such as avatars and inline thread links) to reference the same Asset without copying bytes.
