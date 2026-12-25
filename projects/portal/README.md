# Portal

Portal is GFMFA's private collaboration workspace for discussions, issues, project boards, shared files, and member management. Members participate under one workspace identity whether or not they have GitHub accounts.

## Architecture

Portal splits ownership across three systems with zero bidirectional sync:

- **GitHub** owns pure work records: discussions, issues, comments, reply trees, issue states, labels, native issue types, organization project boards, and repository issue form templates. Portal writes clean Member Markdown through a single GitHub App installation credential.
- **Cloudflare** (Workers, D1, Queues, Email Sending) owns Members, Tombstones, Groups, Group Leads, Invites, read-only External Identities, Node Sidecar authorship, Assignments, mentions, coalesced email notifications, and Library metadata.
- **Google Drive** stores raw immutable Asset bytes flat inside one dedicated root directory, decoupled from Library Folders and Library Entries.

## Documentation

- [Domain glossary](GLOSSARY.md) defines canonical terms for identity, collaboration, and files.
- [ADR-0005](docs/adr/0005-single-credential-and-sidecar-coordination.md) records the single GitHub write credential, clean Markdown, and D1 coordination model.
- [ADR-0006](docs/adr/0006-three-layer-file-model-and-flat-drive-store.md) records the three-layer file architecture and flat Google Drive byte store.
- [ADR-0007](docs/adr/0007-narrowed-external-write-confirmation.md) records the narrowed external-write confirmation protocol.
- [Operator guide](docs/operations.md) covers provisioning, static backup and clean Day 1 initialization, private configuration, sandbox acceptance, production release, and recovery.

## Local verification

Match the Node version in [verify.yml](../../.github/workflows/verify.yml) and the pinned `pnpm` version in [package.json](../../package.json). Run `pnpm install --frozen-lockfile` at the repository root, then run the checks below from `projects/portal`:

| Change | Check | Passing result |
| --- | --- | --- |
| Markdown mentions or YAML issue templates | `node --test test/codec.test.ts` | Every codec and template test passes. |
| Configuration diagnostics or Worker routing | `node --test test/operator.test.ts` | Configuration and routing tests pass with zero secret leakage. |
| Live verification or contract probe logic | `node --test test/probe.test.ts` | Probe selection, evidence, and cleanup tests pass. |
| Worker behavior or Day 1 D1 schema | `pnpm exec vitest run` | Worker tests pass on fresh D1 databases with the [Day 1 migration](migrations/0001_portal.sql). |
| Web client or browser flows | Run `pnpm exec playwright install chromium --only-shell` once, then `pnpm run browser`. | Playwright passes [browser journeys](browser/portal.spec.ts) against an isolated loopback Worker and real queue consumer. |
| Deployment gates | `node --test ../../tools/test/portal-workflow.test.ts` | Workflow gate tests pass. |
| Production bundle | `pnpm exec cf build` | Cloudflare builds the Worker and static client bundle. |

Worker and browser tests share stateful boundary fakes in [test/boundary.ts](test/boundary.ts) with binding-level D1 fault injection. Local checks use synthetic data; run [sandbox acceptance](docs/operations.md#acceptance-evidence) before releasing deployment, configuration, adapter, or fake changes.
