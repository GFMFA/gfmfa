# Portal

Portal lets Members collaborate on GitHub discussions, issues and project boards. D1 holds Member identities and Node Sidecars. Google Drive stores Asset bytes.

- **Domain language** — Read the [glossary](GLOSSARY.md) before changing identity, collaboration or file behavior.
- **Authorship** — Read the [authority decision](docs/adr/0002-authorship.md) before changing attribution, permissions or credential routing.
- **Asset lifetime** — Read the [storage decision](docs/adr/0003-asset-lifetime.md) before changing placement, references or garbage collection.
- **External writes** — Read the [confirmation decision](docs/adr/0004-external-writes.md) before changing when Portal reports success. For lost responses, HTTP 409 or missing side effects, follow [Contribution recovery](docs/operations.md#investigate-a-contribution), [Drive recovery](docs/operations.md#recover-a-drive-write) or [email recovery](docs/operations.md#check-outbound-email).
- **Environment lifecycle** — Use the [resource inventory](docs/operations.md#provision-one-environment) for provisioning and teardown. [Prepare private configuration](docs/operations.md#prepare-private-configuration) before [sandbox deployment](docs/operations.md#deploy-the-sandbox).
- **Production** — Follow the [upgrade sequence](docs/operations.md#upgrade-an-enabled-deployment) when splitting the single secret from `0b5998e` or rolling back to that workflow. After the split, dispatch current `main` instead of rerunning pre-split runs. Use the [release guide](docs/operations.md#release-to-production) for deployments and settings changes and the [rollback checks](docs/operations.md#roll-back-a-release) for failed releases.
- **Acceptance** — Run `pnpm run verify:deployment` for deployment or configuration changes and `pnpm run probe` with affected targets for adapter or test fake changes. Combine both for mixed changes. Keep local and post-release production checks. Follow [sandbox checks](docs/operations.md#acceptance-evidence) to match `DRIVE_ROOT`, `ORIGIN` and `OWNER` to the confirmed repository and [interpret each evidence field](docs/operations.md#interpret-the-evidence).

## Local verification

Use the Node version in the [verification workflow](../../.github/workflows/verify.yml) and the [pinned pnpm version](../../package.json) to reproduce CI. Run `pnpm install --frozen-lockfile` at the repository root. Run the checks below from `projects/portal`.

| Change | Check | Passing result |
| --- | --- | --- |
| Markdown processing or issue templates | `node --test test/codec.test.ts` | Every codec test passes. |
| Worker behavior or D1 migrations | `pnpm exec vitest run` | Worker tests pass on fresh D1 databases with the [Day 1 migrations](migrations). |
| Browser behavior | Install Chromium with `pnpm exec playwright install chromium --only-shell`, then run `pnpm run browser`. | Playwright passes the [browser journeys](browser/portal.spec.ts) with isolated loopback Workers and the real queue consumer. |
| Configuration and routing | `node --test test/operator.test.ts` | Configuration and Worker routing tests pass. |
| Deployment gates | `node --test ../../tools/test/portal-workflow.test.ts` | The [workflow tests](../../tools/test/portal-workflow.test.ts) pass. |
| Bundling | `pnpm exec cf build` | Cloudflare builds the production Worker and static client. |

Worker and browser tests share [stateful provider fakes](test/boundary.ts). Simulate a D1 failure at the binding after a provider write, without relying on table names. Run `node --test test/probe.test.ts` for [verification commands](probe.ts). Select [contract targets](docs/operations.md#probe-upstream-contracts) before updating fixtures.

For a focused Worker run, pass the affected test path from the [Worker test directory](test) to `pnpm exec vitest run`. Use [the repository verification rules](../../CONTRIBUTING.md#verification) to select the final checks. Local checks use synthetic data and leave live provider behavior unverified.
