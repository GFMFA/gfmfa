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
| `REPO`, `INSTALLATION` | The organization’s private repository and its GitHub App installation ID. Copy GitHub’s `full_name` exactly, including case. [Boards](../src/boards.ts) query the organization and [webhooks](../src/events.ts) compare the full name. |
| `CLIENT`, `CLIENT_SECRET`, `APP_KEY` | The GitHub App client ID, client secret and RSA private key in PEM format. |
| `KEY`, `WEBHOOK` | Two independently generated random secrets. Set the GitHub App webhook secret to the exact `WEBHOOK` value. Back up `KEY` and keep it stable across deployments. Changing it invalidates existing sessions, unused Invites, pending email and GitHub verifications and stored Issue request fingerprints. Existing External Identity tokens also require the original key for decryption. |
| `DRIVE_CLIENT`, `DRIVE_SECRET`, `DRIVE_REFRESH`, `DRIVE_ROOT` | The Google OAuth client ID and secret, offline refresh token and ID of the dedicated root Folder created through the same application. |

| Optional field | Meaning |
| --- | --- |
| `MAX_BYTES` | Maximum size of one Asset in bytes. |
| `GRACE` | Seconds an Orphan Asset must remain unreferenced before it qualifies for trashing. |
| `LOCALE` | A JSON string following the [locale schema](../src/core.ts). Set `lang` for the document language, `signIn` for the email link, `invite` for the invitation subject and `code` for the verification subject. Map [English interface strings](../src/copy.ts) in `ui` and upstream names and descriptions in `taxonomy`. Keep private taxonomy in the authenticated map. |

## Deploy the sandbox

Set `SANDBOX_CONFIG` to the absolute path of the validated sandbox file. Confirm the account, Worker, database and file all refer to the sandbox. Build the sandbox and preview the deployment. Continue only if both commands succeed.

```powershell
pnpm exec cf build
pnpm exec cf deploy --prebuilt --dry-run --secrets-file "$env:SANDBOX_CONFIG"
```

Check the preview against the sandbox D1, Queue, email and secret bindings. Apply migrations to that database. Deploy only after all migrations succeed.

```powershell
pnpm exec cf d1 migrations apply "$env:PORTAL_DB"
pnpm exec cf deploy --prebuilt --secrets-file "$env:SANDBOX_CONFIG"
```

After deployment, open `ORIGIN` and verify that the sign-in form appears. Activate the first admin with `OWNER`, a verification code, a nickname and a real name. Select **Members** and verify the new admin’s real name and nickname.

## Acceptance evidence

Keep `SANDBOX_CONFIG` set to the file used for deployment. Set these additional environment variables before running the [live probe](../probe.ts).

| Variable | Required value |
| --- | --- |
| `CONFIRM_SANDBOX` | The exact `REPO` from the validated sandbox configuration. |
| `OUTSIDER_TOKEN` | A valid GitHub App user token for a person without access to that repository. |
| `ATTACHMENT_ISSUE` | The number of a dedicated sandbox issue. Paste a private image into its body and include the literal text `＠local` with a fullwidth at sign. Keep the body free of GitHub user mentions. |
| `PROBE_OUTPUT` | An unused path in a private directory outside the checkout. |

Wait at least 60 seconds after the last sign-in request for `OWNER` before running `pnpm run probe`. The [sign-in handler](../src/auth.ts) can return HTTP 200 without sending mail during this interval.

The probe writes a test file to Drive and moves it to trash. When it requests email verification, use only a new message delivered to `OWNER` for this run. Check its six-digit subject code and sign-in link before typing `received`. If no new message arrives, end the probe and investigate delivery. The probe then polls the original attachment URL for expiry for up to 20 minutes.

Accept a run only after the command exits successfully and creates the output file. For fixture updates, match each field to the behavior it establishes.

| Output | Evidence and test destination |
| --- | --- |
| `denied`, `outsiderStatus` | Compare the GraphQL error response with the [GitHub adapter](../test/network.ts) and the REST status with the [non-collaborator case](../test/github.worker.test.ts). |
| `issue` | Check the rendered local mention against the [codec assertions](../test/codec.test.ts). The sample omits comments and redacts HTTPS URLs in rendered HTML. |
| `upload`, `completion` | Compare the first chunk’s status and range and the final status with the [Drive relay tests](../test/assets.worker.test.ts) and [browser upload fixture](../browser/local.ts). |
| `email` | This is the request status. The inbox check establishes delivery. Compare subject and link expectations with the [sign-in tests](../test/auth.worker.test.ts). |
| `refreshed` | The probe verifies access, expiry and renewed access. The file stores the pass flag. Check the [attachment proxy tests](../test/assets.worker.test.ts) when changing this behavior. |

Keep raw evidence private. Share only sanitized results with the tested commit and run date.

## Release to production

1. Keep `PORTAL_DEPLOY` disabled until the first release candidate passes sandbox acceptance. Repeat provisioning with production resources. Set the Actions secrets `PORTAL_CONFIG`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `PORTAL_DB`. Use the contents of the validated production file for `PORTAL_CONFIG`. Set the Actions variable `PORTAL_WORKER` to the production Worker name.
2. Review [pending migrations](../migrations) against the live schema. Record a D1 recovery point and verify both the live Worker and its replacement can use the migrated schema. For a first deployment, check the candidate against a fresh database. For upgrades, compare [migration 0007](../migrations/0007_issue_creations.sql) with the live Node Sidecar inserts. Adding a column breaks positional inserts that omit a column list. Deploy a compatible writer before applying this migration to an older installation.
3. Set the Actions variable `PORTAL_DEPLOY` to `true` when the candidate is ready. While enabled, every push to `main` that passes the `verify` and `browser` jobs can deploy. The workflow does not check the sandbox commit. For a single release, isolate the candidate push and disable the variable once its [deployment job](../../../.github/workflows/verify.yml) starts. Check the deployed commit against the accepted candidate and confirm the build, migrations and deployment each succeed. Open the production origin and check sign-in and authenticated directory access. Remove temporary copies of secrets after verifying secure storage.
4. If release checks fail, disable `PORTAL_DEPLOY` and compare the deployed Worker version and applied migrations. Restore only a Worker compatible with the live D1 schema. Evaluate writes since the recovery point before any database restore.

## Investigate an issue submission

Start with the Member and the original submission. Check the issue number in GitHub if Portal returned one. The [creation handler](../src/issue-creation.ts) records the result separately from the Node Sidecar. Use the [fault tests](../test/issue-create.worker.test.ts) to reproduce failures without creating live issues.

| Observation | Next check |
| --- | --- |
| The browser lost the response | Resubmit unchanged input in the same open form. If D1 holds the result, Portal returns the original number. Editing the input between submissions or opening a new form generates a new request ID. |
| Portal returns HTTP 409 for a repeated request | Check whether the same Member reused the ID with different input or the reservation still lacks a confirmed node. Check GitHub before starting a new submission. |
| GitHub rejects the write | Check the [gateway’s rejection classification](../src/github.ts). A definite rejection releases the reservation. An ambiguous outcome keeps it reserved. |
| GitHub has the issue but the Member cannot edit it | Check the [Queue consumer](../src/refresh.ts) for recovery from the creation message or stored receipt. Verify the original Member can edit and later assignments remain intact. |
| Queue delivery fails after D1 saves the receipt | Check the next [scheduled retry](../src/reconcile.ts) and verify delivery for the original issue number. |
| Portal requests an admin check | Neither D1 nor Queue confirmed retention of the mapping. Establish the author and assignments independently of the editable issue body. Preserve the existing issue while investigating. |

Clients outside the browser must reuse the same request ID and input to replay a submission. Each request that omits the ID starts a separate operation.
