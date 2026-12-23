# Portal operations

Run commands from `projects/portal` after [local verification](../README.md#local-verification). Start with an isolated sandbox. The probe writes to Drive and sends real email.

## Provision one environment

1. Run `pnpm run wizard`. Complete each provider step before continuing. The [wizard](../operator.ts) lists the GitHub App permissions, callback and webhook paths, event subscriptions, Google OAuth requirements and Cloudflare resources. Use a distinct Worker, D1 database, queue, GitHub App installation, private repository, Drive root and sender for the sandbox.
2. Prepare the private JSON file described below. Give the wizard its path. Validation succeeds when the wizard writes a new file ending in `.validated` with a PKCS#8 key. Keep both files outside the checkout with access limited to the operator.
3. Set `PORTAL_WORKER` to the Worker name and `PORTAL_DB` to the D1 database ID. Use the [Worker configuration](../cloudflare.config.ts) to check the queue name and the database binding before building. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` for an account authorized to apply migrations and deploy this Worker.

### Private configuration

Use string values throughout. The [validator](../operator.ts) owns the field constraints and defaults. Omit optional fields to use those defaults.

| Required fields | Values |
| --- | --- |
| `ORIGIN`, `OWNER` | The exact HTTPS origin without a trailing slash and the email address of the first admin. |
| `FROM`, `SENDER` | An address on the verified sending subdomain and its display name. |
| `REPO`, `INSTALLATION` | The private repository in `owner/name` form and its GitHub App installation ID. |
| `CLIENT`, `CLIENT_SECRET`, `APP_KEY` | The GitHub App client ID, client secret and RSA private key in PEM format. |
| `KEY`, `WEBHOOK` | Two independently generated random secrets. Use `WEBHOOK` for GitHub delivery verification. Back up `KEY` before onboarding Members. Replacing it invalidates sessions and prevents decryption of existing External Identity tokens. |
| `DRIVE_CLIENT`, `DRIVE_SECRET`, `DRIVE_REFRESH`, `DRIVE_ROOT` | The Google OAuth client ID and secret, offline refresh token and ID of the dedicated root Folder created through the same application. |

| Optional field | Meaning |
| --- | --- |
| `MAX_BYTES` | Maximum size of one Asset in bytes. |
| `GRACE` | Seconds an Orphan Asset must remain unreferenced before it qualifies for trashing. |
| `LOCALE` | A JSON string following the [locale schema](../src/core.ts). Set `lang` for the document language, `signIn` for the email link, `invite` for the invitation subject and `code` for the verification subject. Map [English interface strings](../src/copy.ts) in `ui` and upstream names and descriptions in `taxonomy`. Keep private taxonomy in the authenticated map. |

## Deploy the sandbox

Set `SANDBOX_CONFIG` to the absolute path of the validated sandbox file. Confirm the account, Worker, database and file all refer to the sandbox. Run each command only after its predecessor succeeds. Stop after the dry run and confirm the preview lists the sandbox D1, Queue, email and secret bindings before applying migrations.

```powershell
pnpm exec cf build
pnpm exec cf deploy --prebuilt --dry-run --secrets-file "$env:SANDBOX_CONFIG"
pnpm exec cf d1 migrations apply "$env:PORTAL_DB"
pnpm exec cf deploy --prebuilt --secrets-file "$env:SANDBOX_CONFIG"
```

After deployment, open `ORIGIN` and verify that the sign-in form appears. Activate the first admin with `OWNER`, a verification code, a nickname and a real name. Confirm that the Member directory opens.

## Acceptance evidence

Use the [live probe](../probe.ts) for initial provisioning, the first integrated deployment and fixture refreshes. Keep the sandbox configuration from the deployment step. Set these additional environment variables for the probe.

| Variable | Required value |
| --- | --- |
| `CONFIRM_SANDBOX` | The exact `REPO` from the validated sandbox configuration. |
| `OUTSIDER_TOKEN` | A valid GitHub App user token for a person without access to that repository. |
| `ATTACHMENT_ISSUE` | The number of a dedicated sandbox issue. Paste a private image into its body and include the literal text `＠local` with a fullwidth at sign. Keep the body free of GitHub user mentions. |
| `PROBE_OUTPUT` | An unused path in a private directory outside the checkout. |

Run `pnpm run probe`. Confirm receipt only after checking the six-digit subject code and the sign-in link in the sandbox inbox. The probe writes a test file to Drive and moves it to trash. It polls the first attachment URL for expiry for up to 20 minutes.

Accept the run only if it exits successfully and creates the output file. Check the recorded access denial, rendered mention, resumable upload response, completed upload, email request and refreshed attachment. Compare the relevant payloads with the [Worker network fixture](../test/network.ts), [Drive fixture](../test/assets.worker.test.ts), [mail fixture](../test/fixture.ts) and [browser provider responses](../browser/local.ts) before updating tests. Keep raw evidence private. Share only sanitized results with the tested commit and run date.

## Release to production

1. Keep `PORTAL_DEPLOY` disabled until sandbox acceptance passes for the release candidate. Repeat provisioning with production resources. Set the Actions secrets `PORTAL_CONFIG`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `PORTAL_DB`. Use the contents of the validated production file for `PORTAL_CONFIG`. Set the Actions variable `PORTAL_WORKER` to the production Worker name.
2. Review [pending migrations](../migrations) against the live schema. Record a D1 recovery point and verify the current and replacement Workers can both use the migrated schema. If either cannot, arrange a compatible rollout before enabling deployment.
3. Set the Actions variable `PORTAL_DEPLOY` to `true`. On the next push to `main`, inspect the [deployment job](../../../.github/workflows/verify.yml). Confirm the build, migrations and deployment each succeed. Open the production origin and check sign-in and authenticated directory access. Remove temporary copies of secrets after verifying secure storage.
4. If release checks fail, disable `PORTAL_DEPLOY` and compare the deployed Worker version and applied migrations. Restore only a Worker compatible with the live D1 schema. Evaluate writes since the recovery point before any database restore.
