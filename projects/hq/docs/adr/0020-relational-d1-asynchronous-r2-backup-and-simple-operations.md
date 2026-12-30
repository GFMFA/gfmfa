# Relational D1 storage, asynchronous R2 backup, and simple operations

HQ serves 10 to 100 active **Members** across a few dozen **Spaces** on Cloudflare Workers Paid at `$5` per month and one personal Google Drive account, run by a single operator. HQ stores domain state in normalized SQLite tables in one Cloudflare D1 database, relays 8 MiB resumable uploads directly to flat Google Drive storage, isolates untrusted media on a separate same-site origin checked live against the D1 primary, and pairs 30-day D1 Time Travel with one asynchronous daily gzipped JSON snapshot in private Cloudflare R2 expired by an R2 lifecycle rule.

## Considered Options

- **Synchronous external R2 hash-chained ledger, replay-based restore, and encrypted cold-archive staging.** Our earlier design appended protected mutations to an R2 ledger to stop D1 rollbacks from resurrecting prior purges or revocations. We replaced it because 10 effect kinds across 14 mutation sites failed closed with HTTP `503` during R2 outages, and the multi-step replay restore added operational risk for one non-expert operator.
- **Single-table temporal JSON storage with a global `revisions` sequence.** Our earlier `records` table with `since`/`until` columns and 34 virtual columns existed solely for snapshot exports and ledger reconciliation, while serializing unrelated **Space** writes behind one sequence.
- **Rely on D1 Time Travel and manual local SQL exports without R2.** Time Travel retains only 30 days on Workers Paid, Cloudflare's D1 export REST API blocks concurrent writes and rejects FTS5 tables, and manual exports risk missed backups.
- **Sandboxed inline PDF preview via `pdfjs-dist` on the media origin.** Required an `allow-scripts` CSP exception on the isolated media origin and shipped the largest frontend dependency; serving PDFs as downloads lets native viewers handle reading safely.
- **Durable Objects, KV caching, R2 upload staging, Cloudflare Images, single-origin media, or Google Drive backups.** One D1 database stays within paid limits without stale KV revocation windows, direct Drive relays avoid a second binary store, Drive API terms forbid using Drive for backups without consent, and single-origin media weakens isolation.

## Consequences

- **Member** requests never write to R2, so an R2 outage causes zero mutation failures, and scheduled Cron tasks run in isolated error boundaries so one failure never blocks another.
- Restoring an earlier D1 Time Travel point or R2 snapshot rolls state back to that recovery point while omitting ephemeral credentials. Post-backup purges, role changes, and revocations do not replay mechanically and must be reviewed and reapplied manually before reopening traffic to regular **Members**.
- Because Google Drive originals are not mirrored, restored rows pointing to deleted Drive objects remain valid in D1 while downloads fail as unavailable.
- Application non-snooping governs HQ interfaces rather than client-side encryption against the cloud infrastructure operator; operator CLI commands run synchronously without an asynchronous job queue.
