# Portal

Portal lets Members collaborate on GitHub discussions, issues and project boards. D1 holds Member identities and Node Sidecars. Google Drive stores Asset bytes.

- **Domain language** — Read the [glossary](GLOSSARY.md) before changing identity, collaboration or file behavior.
- **Authorship** — Read the [authority decision](docs/adr/0002-authorship.md) before changing attribution, permissions or credential routing.
- **Asset lifetime** — Read the [storage decision](docs/adr/0003-asset-lifetime.md) before changing placement, references or garbage collection.
- **External writes** — Read the [confirmation decision](docs/adr/0004-external-writes.md) before changing when Portal reports success. For lost responses, HTTP 409 or missing side effects, follow [Contribution recovery](docs/operations.md#investigate-a-contribution), [Drive recovery](docs/operations.md#recover-a-drive-write) or [email recovery](docs/operations.md#check-outbound-email).
- **Operations** — [Provision an environment](docs/operations.md#provision-one-environment) before its first use. Follow the [sandbox deployment](docs/operations.md#deploy-the-sandbox) for testing and the [production release](docs/operations.md#release-to-production) for rollout. If release checks fail, follow the [rollback procedure](docs/operations.md#roll-back-a-release).
- **Acceptance** — Collect [live evidence](docs/operations.md#acceptance-evidence) for initial setup, the first integrated deployment and provider fixture updates.

## Local verification

Use the Node version in the [verification workflow](../../.github/workflows/verify.yml) and the [pinned pnpm version](../../package.json) to reproduce CI. Run `pnpm install --frozen-lockfile` at the repository root. Run the checks below from `projects/portal`.

| Change | Check | Passing result |
| --- | --- | --- |
| Markdown processing or issue templates | `node --test test/codec.test.ts` | Every codec test passes. |
| Worker behavior or D1 migrations | `pnpm exec vitest run` | Worker tests pass on fresh D1 databases with the [Day 1 migrations](migrations). |
| Browser behavior | Install Chromium with `pnpm exec playwright install chromium --only-shell`, then run `pnpm run browser`. | Playwright passes the [browser journeys](browser/portal.spec.ts) with isolated loopback Workers and the real queue consumer. |
| Deployment configuration or bundling | `pnpm exec cf build` | Cloudflare builds the production Worker and static client. |

Worker and browser tests share [stateful provider fakes](test/boundary.ts). Simulate a D1 failure at the binding after a provider write, without relying on table names. Use the [sandbox probe](probe.ts) to check provider contracts before updating fixtures.

For a focused Worker run, pass the affected test path from the [Worker test directory](test) to `pnpm exec vitest run`. Use [the repository verification rules](../../CONTRIBUTING.md#verification) to select the final checks. Local checks use synthetic data and leave live provider behavior unverified.
