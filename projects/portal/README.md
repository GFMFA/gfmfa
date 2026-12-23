# Portal

Portal lets Members collaborate on GitHub discussions, issues and project boards. D1 holds Member identities and Node Sidecars. Google Drive stores Asset bytes.

- **Domain language** — Read the [glossary](GLOSSARY.md) before changing identity, collaboration or file behavior.
- **Operations** — [Provision an environment](docs/operations.md#provision-one-environment) before its first use. Follow the [sandbox deployment](docs/operations.md#deploy-the-sandbox) for testing and the [production release](docs/operations.md#release-to-production) for rollout. If release checks fail, follow the [rollback procedure](docs/operations.md#roll-back-a-release).
- **Acceptance** — Collect [live evidence](docs/operations.md#acceptance-evidence) for initial setup, the first integrated deployment and provider fixture updates.

## Local verification

Use the Node version in the [verification workflow](../../.github/workflows/verify.yml) and the [pinned pnpm version](../../package.json) to reproduce CI. Run `pnpm install --frozen-lockfile` at the repository root. Run the checks below from `projects/portal`.

| Change | Check | Passing result |
| --- | --- | --- |
| Markdown processing or issue templates | `node --test test/codec.test.ts` | Every codec test passes. |
| Worker behavior or D1 migrations | `pnpm exec vitest run` | All Worker tests pass against migrated local D1 databases. |
| Browser behavior | Install Chromium with `pnpm exec playwright install chromium --only-shell`, then run `pnpm run browser`. | Playwright completes the [browser journey](browser/portal.spec.ts) against a loopback Worker with simulated providers. |
| Deployment configuration or bundling | `pnpm exec cf build` | Cloudflare builds the production Worker and static client. |

For a focused Worker run, pass the affected test path from the [Worker test directory](test) to `pnpm exec vitest run`. Use [the repository verification rules](../../CONTRIBUTING.md#verification) to select the final checks. Local checks use synthetic data and leave live provider behavior unverified.
