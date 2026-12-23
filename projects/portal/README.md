# Portal

Portal is a private collaboration workspace. GitHub holds discussions, issues and boards, D1 holds identity and Node Sidecar records, and Drive stores Asset bytes. The Worker never serves repository files. Only the upstream issue template directory is read.

## Local verification

Use Node 24 or newer and the repository's pinned pnpm. Run `pnpm install --frozen-lockfile` at the root. Inside this directory run:

- `node --test test/codec.test.ts` for Markdown and YAML.
- `pnpm exec vitest run test/auth.worker.test.ts` for an individual Worker suite.
- `pnpm exec playwright install chromium --only-shell` then `pnpm run browser` for a local Chromium session with disposable D1, a fake mailbox and simulated upstreams. The browser fixture binds only to loopback. Never deploy it.
- `pnpm exec cf build` to compile the production Worker and static client.

Run `pnpm run verify:all` at the repository root. Live probes stay outside these checks.

## Provisioning

Run `pnpm run wizard` against a dedicated sandbox first. The wizard walks through the Cloudflare plan, sender, GitHub App, Google OAuth and CI settings. Keep all input and generated files outside Git and remove them after transferring secrets. Use the least privilege needed to deploy the Worker and apply D1 migrations. The queue name is the Worker name followed by `-events`. Set the Worker domain to the exact HTTPS origin in the configuration. Route GitHub App callbacks to `/callback` and webhook deliveries to `/webhook`.

The configuration JSON uses strings throughout. Provide the private organization/repository pair in REPO, GitHub CLIENT, CLIENT_SECRET, INSTALLATION, APP_KEY and WEBHOOK, a separate high-entropy KEY, the bootstrap OWNER email, ORIGIN without trailing slash, SENDER display name and subdomain FROM address. DRIVE_CLIENT, DRIVE_SECRET, DRIVE_REFRESH and DRIVE_ROOT must belong to the same Drive app. MAX_BYTES defaults to 5 GiB and GRACE defaults to 604800 seconds. LOCALE is a JSON-encoded object with optional lang, signIn, invite, code, ui and taxonomy entries. Use [English keys](src/copy.ts) for ui and upstream names or descriptions for taxonomy. Keep private mappings in taxonomy. Sign in with OWNER and supply both names to activate the first admin. Back up KEY securely. Changing it invalidates sessions and makes existing encrypted GitHub refresh tokens unreadable.

## Acceptance evidence

Use a separate sandbox deployment. Set SANDBOX_CONFIG to its validated JSON file path, CONFIRM_SANDBOX to its exact REPO, OUTSIDER_TOKEN to a valid non-collaborator GitHub App user token, ATTACHMENT_ISSUE to a sandbox issue number containing a pasted private image and the plain text `＠local` (fullwidth at sign, no other mentions) and PROBE_OUTPUT to a fresh private path. Run `pnpm run probe`. It checks access denial and rendered mentions, reads the signed image until expiry, uploads a 262145-byte file under the sandbox root, moves that file to trash and asks for confirmation of a real email to OWNER. Review output privately, remove identifiers and credentials, and compare payloads to the [test adapters](test/network.ts) before refreshing fixtures. Never publish raw responses.

For production, set the Actions secrets and variable shown by the wizard. Enable PORTAL_DEPLOY only after acceptance. The [verification workflow](../../.github/workflows/verify.yml) builds and deploys on main after both gates. Check the migration history and take a D1 recovery point before deployment. Roll back the Worker version through Cloudflare while retaining additive schema changes. Disable deployment before changing infrastructure.
