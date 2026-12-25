# Three-layer file model and flat Google Drive store

Portal divides file storage into three independent layers. Google Drive stores physical file bytes flat inside one dedicated root directory. D1 tracks immutable logical Assets under permanent `/assets/:id` URLs and owns the Library hierarchy of Folders and Library Entries. Trashing or emptying a Library Entry removes only that catalog placement while leaving the underlying Asset live for Contributions, avatars, and other Library Entries. Physical byte removal requires an explicit admin purge.

## Considered Options

- **Mirrored Google Drive folder trees with scheduled full-repository garbage collection**, superseded from ADR-0003. Mirroring Folders, file moves, and trash state into Google Drive required a nine-state recovery machine, Drive empty-folder sweeps, and periodic full-repository GitHub crawls to infer unreferenced files.
- **Store Folder placement and trash state directly on Assets.** Coupling Library state to Asset records makes routine Library cleanup risk breaking active threads and Member avatars.

## Consequences

- Creating, renaming, moving, trashing, restoring, and emptying Library Entries execute as immediate D1 transactions with zero Google Drive mutations.
- Scheduled maintenance verifies `appProperties.portalId` before deleting incomplete upload sessions older than seven days. It also converges interrupted explicit admin purges forward to `purged`.
- Separating Asset identity from Library placement lets avatars, inline thread links, and multiple Library Entries reference the same Asset without copying bytes.
