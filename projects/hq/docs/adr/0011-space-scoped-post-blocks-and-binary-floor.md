# Space-scoped Post with orthogonal Blocks and decoupled binary floor

Treating binary storage as a peer **Space** concept alongside **Post** conflated inline media, attachments, avatars, and cloud-drive storage into one blurry abstraction with awkward cross-ownership rules. HQ models **Post** as the core asynchronous **Space**-scoped collaboration unit, keeps views as read-only projections, and composes every **Entry** as an ordered flat sequence of orthogonal **Blocks** over one permission-isolated, **Member**-invisible immutable binary layer.

## Considered Options

- **Pair Post with a peer Space-owned file concept.** This leaked Google Drive storage semantics into **Space** without serving bulk cloud-drive workflows or cross-**Post** media reuse.
- **Classify Blocks into a closed three-category ownership taxonomy.** Composite **Blocks** combine local metadata, binary handles, external references, and independent state in one unit, so one thin versioned envelope contract avoids artificial classification friction.
- **Store monolithic single-row Post JSON or per-Block SQL rows.** Prototyping showed monolithic rows hit D1's 2 MB single-row limit around 1,500 multi-photo replies, while per-**Block** rows tripled row counts and reordering churn. Entry-scoped rows with slim projection indexes stay near 2 KB.
- **Embed high-privacy interactive state in Post revision logs or deduplicate blobs globally across Spaces.** Revision logs allow voter-choice linkage from portable backups, and cross-**Space** hash deduplication creates a private-**Space** existence oracle.

## Consequences

- Dedicated capabilities such as **Drive** build on the same isolated binary floor and integrate with **Posts** through **Blocks** without distorting **Post** ownership.
- Unknown **Block** types preserve their versioned envelope losslessly, and **Blocks** with stricter concurrency or privacy invariants such as anonymous ballots may own isolated state referenced from the **Entry**.
- Deleting or purging an **Entry** releases only **Entry**-owned binary handles with no remaining live, edit-history, Trash, or upload-lease references, leaving independently owned targets untouched.
