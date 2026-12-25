# AGENTS.md

Portal runs on Cloudflare Workers, D1, Queues, and Email Sending. Read the relevant context pointer below before modifying a subsystem.

## Context pointers

- **Domain vocabulary**: read [GLOSSARY.md](GLOSSARY.md) before naming or changing identity, collaboration, or file behavior.
- **Authorship and coordination**: read [ADR-0005](docs/adr/0005-single-credential-and-sidecar-coordination.md) before changing GitHub writes, External Identities, Assignments, mentions, or notifications.
- **Files and storage**: read [ADR-0006](docs/adr/0006-three-layer-file-model-and-flat-drive-store.md) before changing Assets, Folders, Library Entries, Google Drive transport, or physical purges.
- **External writes**: read [ADR-0007](docs/adr/0007-narrowed-external-write-confirmation.md) before changing Contribution creation receipts, upload or purge recovery, or email rollback.
- **Web interface and copy**: keep UI strings registered in [src/copy.ts](src/copy.ts) and visual tokens in [web/tokens.css](web/tokens.css) before editing `web/`.
- **Local verification**: read [README.md](README.md#local-verification) to select the check command for your change.
- **Operations and recovery**: read [docs/operations.md](docs/operations.md) before changing deployment settings, live probes, or incident runbooks.

## Module boundaries

- Keep `src/drive.ts` limited to Google Drive HTTP transport; own upload, purge, and scheduled storage lifecycle in `src/storage.ts`.
- Keep Contribution creation confirmation, receipt retention, and outbox notification retries in `src/confirmations.ts`.
- Keep Worker and browser tests on public seams using stateful boundary fakes in `test/boundary.ts` and binding-level D1 fault injection.
