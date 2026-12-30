# Asymmetric Space visibility, locked Post freeze, and Day-0 governance

Converting a private **Space** to open in place exposes historical **Posts**, edit history, and **Drive** **Files** written under private expectations, even with unanimous **Space Manager** approval. HQ blocks in-place private-to-open conversion, allows confirmed one-way open-to-private conversion on active non-**Commons** **Spaces**, freezes access-widening mutations on archived **Spaces**, treats locked **Posts** as full-record freezes that still allow sensitive purge, and keeps **Organization** exit as an **Org Admin** deactivation action.

## Considered Options

- **In-place private-to-open conversion with high approval thresholds.** Raises friction without preventing retroactive exposure of departed or deactivated **Members**' private contributions.
- **Block both visibility directions on Day 0.** Prevents accidental exclusion, but leaves active open **Spaces** with no way to tighten access when work turns sensitive.
- **Block cross-visibility copying out of private Spaces or add automated scanning.** Blocking in-app copy cannot stop download and re-upload by authorized **Members**, while automated scanning breaks non-snooping and cost bounds.
- **Reply-only Post locking.** Lets participants rewrite contested statements after a **Space Manager** locks a **Post** to freeze the record.
- **Cache titles or allow unscrubbed free-text reasons on sensitive purge notices.** Leaks scrubbed secrets after an immediate sensitive purge.
- **Self-service Organization departure.** Risks accidental self-lockout and adds handover state machines for sole **Org Admins** and sole private **Space Managers**.

## Consequences

- Continuing a private **Space**'s work across the whole **Organization** requires archiving the private **Space**, creating a new open **Space**, and copying selected **Files** explicitly. Independently, authorized **Members** may copy **Attachment** **Blocks** and **Drive** **Files** from a private **Space** into an open **Space** after a high-contrast confirmation warning, producing an independent copy that survives source sensitive purge.
- Open-to-private conversion requires an explicit initial active-**Member** roster designating at least one active **Space Manager**, warns about excluded historical contributors without revealing prior sensitive purges, and grants a fallback **Org Admin** private access only if included in that roster.
- Locking a **Post** freezes replies, author edits, and routine author Trash while permitting immediate sensitive purge; **Space** archival takes strict precedence over **Post** lock.
- **Org Admins** or affected **Members** escalate severe legal or malware incidents to the cloud infrastructure operator. Governance notices stay metadata-only in catch-up with zero outbound email, and sensitive purge or Trash expiry scrubs prior non-purge notice reasons.
- Blind **Org Admin** disposal of an orphaned private **Space** exposes only opaque ID, creation and orphaned timestamps, and logical byte usage, while disposal of an archived private **Space** by its own **Space Manager** writes zero **Organization**-level audit rows.
