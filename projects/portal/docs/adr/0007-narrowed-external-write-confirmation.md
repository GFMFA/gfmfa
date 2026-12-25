# Narrowed external-write confirmation protocol

Non-transactional writes to external providers cannot share a D1 transaction, and safe recovery depends on whether the remote mutation can be observed or retried cleanly. Portal keeps Folders, Library Entries, and Assignments as plain D1 transactions, and matches each external operation's coordination strategy to its provider semantics.

## Considered Options

- **Broad change-lease locking across Assignments, Drive Folders, and Drive moves.** Our earlier Portal design locked existing GitHub nodes for body-rewriting Assignments and coordinated mirrored Drive folder transitions. We dropped it because moving Assignments and Library operations solely into D1 removes the need for cross-system leases there.
- **Retry every failed external creation automatically.** A dropped response is indistinguishable from a dropped request and would publish duplicate Contributions.

## Consequences

- **GitHub Contribution creations**: definite pre-execution rejections release the reservation for clean retry. Unknown outcomes retain the reservation to prevent duplicate submissions; operators must check GitHub before deciding how to recover. Once GitHub confirms creation, local follow-up failures do not turn that confirmation into a failed submission, and unfinished Sidecar, Assignment, label, or notification work recovers from a retained receipt or Queue message, surfacing a recovery warning only when both handoffs fail.
- **Google Drive uploads and explicit admin purges**: definite rejections release the transfer or purge lock cleanly. Interrupted uploads reconcile against Drive state under the root directory, and interrupted admin purges retry idempotent deletion forward until the Drive object is missing rather than reviving the Asset.
- **Outbound single-recipient Invite and sign-in emails**: send failures roll back the newly created local rows atomically so the actor can retry immediately.
