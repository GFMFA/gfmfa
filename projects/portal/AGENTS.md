# AGENTS.md

Portal runs on Cloudflare Workers, D1, Queues, and Email Sending with three strict data boundaries: GitHub owns pure work records, Cloudflare owns Members, coordination, and metadata, and Google Drive stores flat immutable Asset bytes under one root directory.

## Context pointers

- **Domain vocabulary**: read [GLOSSARY.md](GLOSSARY.md) before naming or changing identity, collaboration, or file behavior.
- **Authorship and coordination**: read [ADR-0005](docs/adr/0005-single-credential-and-sidecar-coordination.md) before changing GitHub writes, External Identities, Assignments, mentions, or notifications.
- **Files and storage**: read [ADR-0006](docs/adr/0006-three-layer-file-model-and-flat-drive-store.md) before changing Assets, Folders, Library Entries, Google Drive transport, or physical purges.
- **External writes**: read [ADR-0007](docs/adr/0007-narrowed-external-write-confirmation.md) before changing Contribution creation receipts, upload or purge recovery, or email rollback.
- **Local verification**: read [README.md](README.md#local-verification) to select the exact check command for your change.
- **Operations and recovery**: read [docs/operations.md](docs/operations.md) before changing deployment settings, live probes, or incident runbooks.

## Invariants

- Send every Portal-initiated GitHub mutation with the GitHub App installation token and unmodified Member Markdown.
- Keep Assignments, Folders, and Library Entries as pure D1 transactions with zero upstream writes.
- Keep `src/drive.ts` limited to Google Drive HTTP transport; own upload, purge, and scheduled lifecycle state in `src/storage.ts`.
- Keep Contribution creation confirmation, receipt retention, and notification outbox retries inside `src/confirmations.ts`.
- Keep Worker and browser tests on the public seams using stateful boundary fakes in `test/boundary.ts` and binding-level D1 fault injection.
