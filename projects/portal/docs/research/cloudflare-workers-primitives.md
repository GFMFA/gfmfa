# Cloudflare Workers Paid for standalone Portal

**Choose the boundary that needs to agree on a write.** [D1 batches][10] can change several tables together and support one [full-text index][9] across a database. A [SQLite-backed Durable Object][34] can coordinate a busy discussion independently, but [search across objects][31] needs a separate index. [KV][18] trades freshness for cached reads. [R2][22] can publish immutable Asset bytes or a completed export under a strongly consistent key.

**The backup requirement changes the comparison.** [D1's SQL export][7] blocks requests and rejects databases with virtual tables. [Durable Object export][31] can read cold storage without calling the live object, but targets one object and can miss recent writes. For an online workspace export, design for a named, reproducible version rather than copying whatever is current on each page.

This is a comparison, not an architecture decision. Prices and limits below are from Cloudflare documentation checked 2026-12-26. Portal examples and export procedures are proposed designs, not platform guarantees.

## What fits in $5 per month?

[Workers Paid Standard][1] has a $5 monthly minimum, not a spending ceiling. The table shows monthly allowances and additional usage rates in USD. M = million; B = billion. Count retries, index maintenance and backup traffic alongside interactive use.

| Meter | Included | Beyond allowance |
| --- | --- | --- |
| [Worker execution][1] | 10M requests; 30M CPU ms | $0.30/M requests; $0.02/M CPU ms |
| [D1][5] | 25B rows read; 50M written; 5 GB | $0.001/M reads; $1/M writes; $0.75/GB-month |
| [Durable Object compute][13] | 1M requests; 400,000 GB-seconds | $0.15/M requests; $12.50/M GB-seconds |
| [Durable Object SQLite][13] | 25B rows read; 50M written; 5 GB-month | $0.001/M reads; $1/M writes; $0.20/GB-month |
| [KV][17] | 10M key reads; 1M each of writes, deletes and lists; 1 GB | $0.50/M reads; $5/M for each other operation type; $0.50/GB-month |
| [R2 Standard free tier][21] | 10 GB-month; 1M Class A (e.g. PUT, LIST); 10M Class B (e.g. GET, HEAD) | $4.50/M A; $0.36/M B; storage transition below |
| [Queues][25] | 1M operations | $0.40/M |
| [Email Sending][30] | 3,000 billable outbound emails per account | $0.35/1,000 |

- **Budget CPU separately.** At 10M requests, the [included CPU][1] averages only 3 ms/request. A Durable Object also accrues [duration charges][13] while running or idle but unable to hibernate.
- **Count rows scanned, not results.** A [D1][5] scan of 100,000 rows repeated 250,000 times uses 25B reads even if each search returns one match. An index can cut reads but adds writes when its indexed column changes. Replicas have no separate surcharge.
- **Activate R2 separately.** [R2 requires a subscription][35]. [Direct egress is free][21]; the free tier excludes Infrequent Access. Standard pay-as-you-go storage above allowance is $0.015/GB-month on the review date. New subscriptions or re-subscriptions starting January 1, 2027 pay $0.0185; pre-January subscriptions switch March 15, 2027. Keeping three 4 GB exports all month would consume 12 GB-month before Assets.

## Where state lives and what a reader sees

### D1: one SQL database, optional regional reads

[Placement][11] defaults near the database creation request. A location hint is best effort. Without [read replication and the Workers Sessions API][6], queries go to the primary. Even with both, writes go there. A distant Member therefore still pays the network round trip for an edit. The [replication guide][6] lists ENAM, WNAM, WEUR, EEUR, APAC and OC, subject to change. Replicas can shorten nearby reads, but asynchronous replication has no documented maximum lag.

- **Freshness.** [`withSession("first-primary")`][10] starts with a current primary read. The default `first-unconstrained` may start stale. Carry `getBookmark()` into the next request's `withSession(bookmark)` for read-your-writes. A [replica may have to catch up][6]. Sequential consistency gives a minimum version, not a frozen snapshot or freshness across unrelated sessions. For revocation checks, prefer a primary read over an unpinned replica.
- **Contention.** Each [database instance processes queries serially][4]. Cloudflare's 1 ms versus 100 ms examples imply ceilings of 1,000 versus 10 queries/s, before request overhead, not regional response-time predictions. [`batch()`][10] sends ordered statements in one round trip and commits all or none. It [counts once][4] toward the default 10,000 queries/invocation (configurable to 10M); budget 30 seconds for the entire batch.
- **Bounds.** [Paid limits][4]: 10 GB/database, 1 TB/account by default, 1M databases; [100,000 included, then $0.10/database-month][5]. Strings, BLOBs and rows each have a 2,000,000-byte limit. Allow 100 KB per statement, 100 bound parameters per query and 50 MB per query result. Keep large Asset bytes out of rows.
- **Search.** [FTS5 and fts5vocab][9] support full-text lookup. Keep canonical text in ordinary tables and rebuild the virtual index on restore; that alone does **not** make [native export][7] work while the virtual table exists.

### SQLite-backed Durable Objects: coordinate per object

[Each object owns private, strongly consistent transactional storage][34]. With one object per discussion, local [SQL, FTS5 and `transactionSync`][14] can serve that discussion. A workspace-wide query would need fan-out or a [separate index][31]; define how quickly edits and permission changes must reach it. With one object for everything, all traffic shares [one soft limit of 1,000 requests/s][12].

[Requests travel to the object's location][15], normally near the first `get()`; hints are best effort. Colocated storage saves a separate database hop but does not make distant calls local. [Paid limits][12] include 500 classes/account, unlimited objects, 10 GB/object, 8 MB per SQL row or BLOB, 100 KB SQL and 100 parameters. CPU defaults to 30 seconds/request, configurable to five minutes.

### KV and R2: keys are not relational queries

- **KV:** [Hot reads use local caches; cold reads can travel farther][18]. Positive and negative lookups can remain stale elsewhere for 60 seconds or longer; even immediate local visibility is not guaranteed. Use for rebuildable views, not access revocation or contended counters. [Limits][16]: one write/s to the same key, 512-byte keys, 1,024-byte metadata, 25 MiB values, minimum cache TTL 30 seconds. [Listing][19] supports prefixes, not a text index.
- **R2:** [Direct reads, deletes and listings are strongly consistent][22]; a custom-domain cache can still serve stale bytes. Use immutable object keys and keep searchable descriptions elsewhere. [Limits][20]: one write/s to a key and at most 10,000 parts. The table rounds to 5 TiB/object and 5 GiB per single upload. Plan below the footnote limits (5 TiB minus 5 GiB per object; 5 GiB minus 5 MiB per upload or part). A [Worker's inbound body limit][0] depends on the zone plan (100 MB on Free or Pro), not the R2 limit. [Eleven nines of designed annual durability][32] does not recover an intentional deletion.

**Regional latency remains a measurement question.** The [D1 replication][6], [object placement][15], [KV caching][18] and [R2 consistency][22] guides do not give comparable regional p95 times. Measure end-to-end reads, writes and first reads after edits from target regions, with cold and warm caches and concurrent exports. Record D1 `meta.served_by_region` and `served_by_primary` to distinguish replica reads from primary traffic.

## Runtime and delivery constraints

- **Workers.** [Paid limits][0]: 128 MB per isolate, not per request; 30 seconds default HTTP CPU, configurable to five minutes. Network waits are not CPU. HTTP wall time has no fixed ceiling while connected, but `waitUntil()` adds at most 30 seconds after response or disconnect. Stream large results. Six outgoing connections can simultaneously await headers. Subrequests default to 10,000/invocation, configurable to 10M including a matching internal-service limit. **Documentation mismatch:** [KV limits][16] still state 1,000 operations across external services, including KV and R2. Budget at most 1,000 combined on those paths until tested; a bulk KV request counts once there.
- **Cache API.** On a deployed [Custom Domain][2], `match`, `put` and `delete` work; dashboard editor and Playground previews have no effect. Entries and deletion are local to a data center. `put` does not use tiered caching; responses carrying `Set-Cookie` are excluded by default. [Paid Cache API limits][0] list 1,000 calls/request and 512 MB/object. Calls also share the subrequest budget. Prefer versioned public assets; never reuse a shared response as proof of Member access.
- **Cron Triggers.** [Five-field UTC schedules][3] can take up to 15 minutes to propagate after changes. [Paid][0]: 1,000 triggers/account; intervals under an hour get 30 seconds default CPU, configurable to five minutes; hourly or longer get 15 minutes CPU. Wall time is 15 minutes either way. Schedule resumable work, not one unbounded dump.
- **Queues.** [At least once][26], [not ordered][27]. [Paid limits][24]: 128 KB/message, 5,000 messages/s/queue, 25 GB backlog, batches up to 100, 250 concurrent push invocations, five minutes maximum consumer CPU and 15 minutes wall time. [Retention][25] defaults to four days, up to 14. A successful small message normally costs three operations (write, read, delete) per 64 KB chunk: about 333,333 one-chunk deliveries before retries. [Batching][28] defaults to a five-second maximum wait and three retries on failure. Acknowledge successes individually, deduplicate by job ID and route exhausted retries to a dead-letter queue.
- **Email Sending.** [Onboard a sending domain][33] with managed DNS including SPF and DKIM for arbitrary recipients on Paid. Routing alone restricts destinations to verified addresses. [Daily quotas][29] vary with account reputation; verified destinations bypass the daily limit but not zone throttling. Maximum 50 recipients across To/Cc/Bcc and 25 MiB including attachments. [Verified destinations are free][30]; accepted sends including hard bounces count otherwise, API rejections do not. Record the [binding's message ID][36], not a claim of inbox delivery. Handle `E_DAILY_LIMIT_EXCEEDED` by deferring sends. The docs do not give a universal starting daily quota or a delivery deadline.

## Portable exports while edits continue

Here, **online** means no planned write pause or database-wide export lock. It does not promise unchanged latency. **Portable** means another system can reconstruct the workspace from documented records and bytes without a Cloudflare recovery bookmark. The following are application designs based on the cited guarantees.

### Separate rollback from export

- **D1.** [Time Travel][8] restores production databases in place, cancels in-flight queries and cannot fork a copy. [Paid retention][4] is 30 days with 10 restores per 10 minutes per database. [Wrangler or REST SQL export][7] blocks other requests and does not support databases containing virtual tables. Automating that export to R2 does not remove either constraint. Do not drop live FTS5 tables for an online backup.
- **Durable Objects.** [Point-in-time recovery][14] covers 30 days per SQLite object. For a single global SQLite object, [CLI or REST export][31] reconstructs a database from stored snapshots and uploaded logs without waking it. A timestamp can omit recent writes; request a specific bookmark and retry HTTP 409 if not uploaded yet. Honor `Retry-After` on 429 and back off on 503. Extract application tables locally, not internal tables. This is a debugging facility, not file-based restore or fleet backup: [two concurrent exports and ten starts per rolling minute per account][12].
- **Reject incomplete copies.** [Object log replay][31] can stop early if an uncommitted transaction exceeds 64 MiB of log frames or return pre-reset state after `deleteAll()` followed by writes. Require CLI `incomplete: false` or a valid REST archive without `INCOMPLETE.txt`. Check archive and SQLite integrity, then independently verify the target revision. Apply access, encryption, retention and residency controls to the copy separately.
- **KV and R2.** Neither the [KV list API][19] nor the [R2 list API][23] documents a snapshot spanning multiple requests. Even [strong R2 listing consistency][22] describes an individual operation. Keep old versions until backup verification finishes.

### Make the cutoff reproducible

1. **D1:** In the same [transactional batch][10] as each edit, append an immutable revision with a database-ordered sequence, including deletion markers. Start recording from the first write or supply a verified baseline at a known sequence. A live scan alone cannot establish one. Read large integer IDs as decimal text before they reach JavaScript to avoid [precision loss][7]. Capture the last committed sequence on the primary, then read by increasing sequence through that cutoff on the primary or a [session at least that current][6]. Never page a mutable table by offset or rely on a session to freeze it. Keep pages well below [result and execution limits][4]; throttle when foreground queries queue.
2. **Durable Objects:** Maintain a registry of object IDs including retired objects. Within each object, use a [synchronous transaction][14] to record revisions and capture a local cutoff before paging. Consume each SQL cursor before awaiting I/O; it has no snapshot guarantee across `await`. Record the registry version and each object's cutoff. This gives per-object consistency only. If edits span objects, add a coordinated commit log or validate and reconcile dependencies before calling the result a workspace snapshot.
3. **KV:** For derived data, export the source and rebuild. Otherwise write immutable generation keys and retain an authoritative manifest of expected keys and checksums. [List][19] up to 1,000 keys/page, following the cursor until `list_complete` even through empty pages. Fetch values, metadata and absolute expirations; retry missing versions against the manifest because [misses are cached][18]. A scan of mutable keys without such a record is best effort only. Skip expired records on restore.
4. **R2:** Write Asset bytes under unique keys before committing references. Pin the exact keys, sizes, metadata and checksums in the revision manifest. [Stream GET bodies][23] directly to an independent destination, bypassing caches; for inventory follow `truncated` and the cursor even on short pages (up to 1,000 entries). Defer purges of pinned objects. Verify every referenced file before publishing the completed manifest under a new [strongly consistent key][22].

### Prove recovery

Use [Cron][3] to start a run and [Queues][26] for bounded chunks. Pass a run ID and range, not the data. Persist progress after writing each deterministic chunk and before acknowledging it; retry safely after interruption. Keep a durable list of unfinished ranges beyond [queue retention][25]. Stream rather than buffering a database in [128 MB][0].

For a restore drill, load versioned schema and ordered records (for example, newline-delimited JSON with explicit binary encoding) into an empty target. Apply deletions, restore referenced bytes, rebuild [FTS5][9], then compare counts, checksums, permissions and search results at the cutoff. Test large integers, long fields, a concurrent edit, deletion and interrupted transfer. Reject a partial manifest. The cited APIs do not establish a cross-store atomic snapshot, a fixed recovery time or a bound on the extra latency of this work.

[0]: https://developers.cloudflare.com/workers/platform/limits/
[1]: https://developers.cloudflare.com/workers/platform/pricing/
[2]: https://developers.cloudflare.com/workers/runtime-apis/cache/
[3]: https://developers.cloudflare.com/workers/configuration/cron-triggers/
[4]: https://developers.cloudflare.com/d1/platform/limits/
[5]: https://developers.cloudflare.com/d1/platform/pricing/
[6]: https://developers.cloudflare.com/d1/best-practices/read-replication/
[7]: https://developers.cloudflare.com/d1/best-practices/import-export-data/
[8]: https://developers.cloudflare.com/d1/reference/time-travel/
[9]: https://developers.cloudflare.com/d1/sql-api/sql-statements/
[10]: https://developers.cloudflare.com/d1/worker-api/d1-database/
[11]: https://developers.cloudflare.com/d1/configuration/data-location/
[12]: https://developers.cloudflare.com/durable-objects/platform/limits/
[13]: https://developers.cloudflare.com/durable-objects/platform/pricing/
[14]: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
[15]: https://developers.cloudflare.com/durable-objects/reference/data-location/
[16]: https://developers.cloudflare.com/kv/platform/limits/
[17]: https://developers.cloudflare.com/kv/platform/pricing/
[18]: https://developers.cloudflare.com/kv/concepts/how-kv-works/
[19]: https://developers.cloudflare.com/kv/api/list-keys/
[20]: https://developers.cloudflare.com/r2/platform/limits/
[21]: https://developers.cloudflare.com/r2/pricing/
[22]: https://developers.cloudflare.com/r2/reference/consistency/
[23]: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
[24]: https://developers.cloudflare.com/queues/platform/limits/
[25]: https://developers.cloudflare.com/queues/platform/pricing/
[26]: https://developers.cloudflare.com/queues/reference/delivery-guarantees/
[27]: https://developers.cloudflare.com/queues/reference/how-queues-works/
[28]: https://developers.cloudflare.com/queues/configuration/batching-retries/
[29]: https://developers.cloudflare.com/email-service/platform/limits/
[30]: https://developers.cloudflare.com/email-service/platform/pricing/
[31]: https://developers.cloudflare.com/durable-objects/observability/export-database/
[32]: https://developers.cloudflare.com/r2/reference/durability/
[33]: https://developers.cloudflare.com/email-service/configuration/domains/
[34]: https://developers.cloudflare.com/durable-objects/concepts/what-are-durable-objects/
[35]: https://developers.cloudflare.com/r2/get-started/
[36]: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
