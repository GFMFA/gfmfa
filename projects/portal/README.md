# Portal

Portal is GFMFA's private collaboration workspace for discussions, issues, project boards, shared files, and member management. Members participate under one workspace identity whether or not they have GitHub accounts.

## Architecture

Portal separates data ownership across three systems without cross-system bidirectional sync:

- **GitHub** owns discussions, issues, comments, reply trees, issue states, labels, native issue types, organization project boards, and repository issue form templates.
- **Cloudflare** runs Portal on Workers, D1, Queues, and Email Sending. It owns Members, Tombstones, Groups, Group Leads, Invites, read-only External Identities, Node Sidecar authorship, Assignments, mentions, coalesced email notifications, and Library metadata.
- **Google Drive** stores raw immutable Asset bytes flat inside one dedicated root directory.

## Documentation

- [Domain glossary](GLOSSARY.md) defines canonical terms for identity, collaboration, and files.
- [Architectural decisions](docs/adr/) record active Portal architecture trade-offs and rationale.
- [Operator guide](docs/operations.md) covers provisioning, private configuration, sandbox acceptance, production release, and recovery.

## Conventions

- Register user-facing UI strings in [src/copy.ts](src/copy.ts) so locale overrides cover every visible label, and keep shared styling tokens in [web/tokens.css](web/tokens.css).
- Keep [src/drive.ts](src/drive.ts) limited to Google Drive HTTP transport so upload, purge, and scheduled storage lifecycle remain owned by [src/storage.ts](src/storage.ts).
- Keep Contribution creation confirmation, receipt retention, and outbox notification retries consolidated in [src/confirmations.ts](src/confirmations.ts).
- Keep Worker and browser tests on public seams using stateful boundary fakes in [test/boundary.ts](test/boundary.ts) with binding-level D1 fault injection.

## Local verification

Match the Node version in [portal.yml](../../.github/workflows/portal.yml) and the pinned `pnpm` version in [package.json](../../package.json). Run `pnpm install --frozen-lockfile` at the repository root, then run `pnpm test` from `projects/portal` for the full local unit and Worker suite or pick a targeted check below:

| Change | Check | Passing result |
| --- | --- | --- |
| Markdown mentions or YAML issue templates | `node --test test/codec.test.ts` | Every codec and template test passes. |
| Configuration diagnostics or Worker routing | `node --test test/operator.test.ts` | Configuration and routing tests pass without printing secret values. |
| Live verification or contract probe logic | `node --test test/probe.test.ts` | Probe selection, evidence, and cleanup tests pass. |
| Worker behavior or D1 schema | `pnpm exec vitest run` | Worker tests pass on fresh D1 databases with [migrations/0001_portal.sql](migrations/0001_portal.sql). |
| Web client or browser flows | Run `pnpm exec playwright install chromium --only-shell` once, then `pnpm run browser`. | Playwright passes [browser journeys](browser/portal.spec.ts) against an isolated loopback Worker and real queue consumer. |
| Deployment gates | `node --test ../../tools/test/portal-workflow.test.ts` | Workflow gate tests pass. |
| Production bundle | `pnpm exec cf build` | Cloudflare builds the Worker and static client bundle. |

Local checks use synthetic data. Pass them before running [sandbox acceptance](docs/operations.md#acceptance-evidence) for deployment, configuration, adapter, or fake changes.
