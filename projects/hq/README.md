# HQ

HQ is the private collaboration home for one Organization. Invited Members verify an email address and start in Commons. They can read a Post as a discussion, Gallery or Table. Each Space also has a Drive.

## Work locally

Use Node.js 24 and the repository's pinned pnpm. Install dependencies with `pnpm install --frozen-lockfile` at the repository root. Run the following commands in `projects/hq`.

| Task | Command | What to expect |
| --- | --- | --- |
| Check a change | `pnpm run typecheck` and `pnpm test` | TypeScript and isolated tests with disposable D1 and R2 storage |
| Check one behavior | `node --test --test-name-pattern "retraction" test/lifecycle.test.ts` | Only the matching cases in that file |
| Check invitation on a phone viewport | `node --test --test-name-pattern "an invited Member joins" test/ui/join.test.ts` | Requires Chromium and an up-to-date HQ build |
| Check Member interactions | `pnpm exec playwright install chromium` once, then `pnpm run browser` | A fresh build and Chromium sessions on separate application and media hosts |
| Package the Worker | `pnpm run build` | Worker modules and static assets under `.cloudflare/output/v1/` |

The browser tests use local HTTPS, synthetic identities and a test inbox. Set `HQ_SCREENSHOTS` to an existing private directory to keep selected screenshots. [Provider examples](test/provider.ts) document the Drive exchanges. Use the [release verification record](https://github.com/GFMFA/gfmfa/issues/107#issuecomment-8162802426) for checks that require live services and a phone.

Run `pnpm run verify` at the root before delivery. For edits confined to the [listed client files and browser tests](verify.json), it typechecks and builds HQ. Other HQ code changes, including fixtures and migrations, run typechecks and `pnpm test`.

For UI changes, run the affected Chromium cases against the latest build. Reuse the build from `verify` or run `pnpm run build` in `projects/hq`. On ready pull requests, [Verify](../../.github/workflows/verify.yml) selects HQ by changed path and requires all three [Chromium groups](../../.github/workflows/hq.yml) to pass when selected.

## Find the relevant contract

- Read the [glossary](GLOSSARY.md) for HQ terms and [architectural decisions](docs/adr/) for the rules on access, authorship, storage and recovery.
- Start at the [Worker](src/index.ts) for origin handling and scheduled work. The [request contracts](src/http.ts) map browser actions to business operations. The [database](src/database.ts) guards each commit against changes in authority or recovery state.
- Check the [Worker configuration](cloudflare.config.ts) and [migrations](migrations/) before following the [release guide](docs/release.md) for provisioning, CI deployment, or secret rotation.
- Follow the [operator guide](docs/operations.md) for delivery failures, emergency suspension, Member recovery, audit, backup or restore.
