# Narrowed external-write confirmation protocol

Portal applies its three-outcome confirmation contract exclusively to three non-transactional external mutations: non-idempotent GitHub Contribution creations, Google Drive chunked byte uploads and explicit admin purges, and outbound email sends for single-recipient Invites and sign-in verification challenges. Folders, Library Entries, and Assignments commit atomically in D1. Post-mutation notifications for idempotent GitHub edits and state changes queue through a D1 outbox with direct Queue fallback.

The three outcomes and required actions are:

1. **Definite pre-execution rejection**: release the reservation or lock so the Member can retry cleanly.
2. **Unknown outcome after a lost response or network interruption**: keep the reservation or intent so duplicate creations stay blocked until recovery observes provider state.
3. **Provider confirmation**: return success to the Member immediately and converge remaining local state or follow-up work asynchronously.

## Considered Options

- **Broad change-lease locking across Assignments, Drive Folders, and Drive moves**, superseded from ADR-0004. Locking existing GitHub nodes for body-rewriting Assignments and coordinating nine-state Drive transitions added recovery complexity that disappears once Assignments and Library operations live solely in D1.
- **Retry every failed external creation automatically.** A dropped response is indistinguishable from a dropped request and would publish duplicate Contributions.

## Consequences

- Once GitHub confirms a new Contribution, Portal records the receipt in D1, enqueues the repair job, and returns HTTP 200 rather than HTTP 500. If both D1 and Queue reject retention, the response includes `recoveryRequired: true`.
- A failed sign-in code or single-recipient Invite email send rolls back the new challenge, cooldown, or Invite atomically so the actor can retry immediately.
