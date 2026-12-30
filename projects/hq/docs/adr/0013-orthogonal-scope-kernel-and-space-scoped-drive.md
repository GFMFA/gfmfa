# Orthogonal scope kernel, Space-scoped Drive, and handle-level CoW

Building each product area as an isolated silo with pairwise bridges cascades changes across modules, leaks foreign metadata when **Space** visibility flips, and hits Google Workspace's 750 GB daily upload-and-copy limit on large cross-**Space** copies. HQ anchors **Posts**, **Drive**, and future capabilities on three kernel contracts: live dynamic scope evaluation on every read and export, opaque references paired with independent copies, and explicit logical copy-on-write (CoW) binary handles over flat immutable Google Drive storage. **Drive** attaches 1:1 to **Space** and inherits its visibility, archival freeze, Trash, and stewardship.

## Considered Options

- **Siloed bounded contexts with cached target metadata.** Caching referenced filenames in **Post** projections leaks formerly open filenames in search and exports when a **Space** becomes private.
- **Strictly sealed per-Space micro-tenants.** Blocking cross-**Space** references forces duplicating shared templates across every **Space** and conflicts with **Organization**-wide capabilities.
- **Physical Google Drive copies (`files.copy`) on every copy.** Uploading a 300 GB multi-camera shoot, copying it across **Spaces**, and ingesting a 25 GB RAW batch consumes 625 GB, or 83.3% of a single serving identity's 750 GB daily quota, and doubles physical storage, whereas logical CoW uses zero copy quota and zero extra bytes.
- **Global `Library` ownership or Day-0 per-File revision stacks.** Our earlier global `Library` design blurred **Space** ownership and required admin-only physical purges; **Space**-scoped **Drive** keeps flat Google Drive storage with zero Drive API calls on logical rename, move, or Trash while deferring per-**File** revision stacks.

## Consequences

- Visibility changes, **Member** removals, and purges govern every reference, preview, download, and export at read time without backfills; unavailable targets degrade uniformly to `UNAVAILABLE`.
- Copies commit independent logical handles only after verifying live source read access and active target write access at commit time. Recursive **Folder** Trash or purge affecting another **Member**'s items requires **Space Manager** authority.
- Logical CoW runs only on explicit authorized copies rather than cross-**Space** content-hash deduplication, avoiding client-observable existence oracles while keeping switching to physical copies invisible to **Members**.
- Product storage views cover only **Spaces** the viewer stewards, keeping unjoined private **Spaces** hidden from product capacity totals.
