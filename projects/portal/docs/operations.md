# Portal operations

After [local verification](../README.md#local-verification), run the commands in PowerShell 7 from `projects/portal`. Start with an isolated sandbox. The probe writes to Drive and sends real email.

## Provision one environment

1. Run `pnpm run wizard`. Complete each provider step before continuing. The [wizard](../operator.ts) lists the GitHub App permissions, callback and webhook paths, event subscriptions, Google OAuth requirements and Cloudflare resources. Use a distinct Worker, D1 database, queue, GitHub App installation, private repository, Drive root and sender for the sandbox.
2. Create the [private configuration](#private-configuration) and give the wizard the path to the JSON file. Validation succeeds when the wizard writes a new file ending in `.validated` with a PKCS#8 key. Keep both files outside the checkout with access limited to the operator.

### Private configuration

Use string values throughout. The [validator](../operator.ts) owns the field constraints and defaults. Omit optional fields to use those defaults.

| Required fields | Values |
| --- | --- |
| `ORIGIN`, `OWNER` | The exact HTTPS origin without a trailing slash and the email address of the first admin. |
| `FROM`, `SENDER` | An address on the verified sending subdomain and its display name. |
| `REPO`, `INSTALLATION` | The organization’s private repository and its GitHub App installation ID. Copy GitHub’s `full_name` exactly, including case. [Boards](../src/boards.ts) query the organization and [webhooks](../src/events.ts) compare the full name. |
| `CLIENT`, `CLIENT_SECRET`, `APP_KEY` | The GitHub App client ID, client secret and RSA private key in PEM format. |
| `KEY`, `WEBHOOK` | Two independently generated random secrets. Set the GitHub App webhook secret to the exact `WEBHOOK` value. Back up `KEY` and keep it stable across deployments. Changing it invalidates existing sessions, unused Invites, pending email and GitHub verifications and the fingerprints used to match repeated issue submissions. Existing External Identity tokens also require the original key for decryption. |
| `DRIVE_CLIENT`, `DRIVE_SECRET`, `DRIVE_REFRESH`, `DRIVE_ROOT` | The Google OAuth client ID and secret, offline refresh token and ID of the dedicated root Folder created through the same application. |

| Optional field | Meaning |
| --- | --- |
| `MAX_BYTES` | Maximum size of one Asset in bytes. |
| `GRACE` | Seconds an Orphan Asset must remain unreferenced before it qualifies for trashing. |
| `LOCALE` | A JSON string following the [locale schema](../src/core.ts). Set `lang` for the document language, `signIn` for the email link, `invite` for the invitation subject and `code` for the verification subject. Map [English interface strings](../src/copy.ts) in `ui` and upstream names and descriptions in `taxonomy`. Keep private taxonomy in the authenticated map. |

## Deploy the sandbox

Set the environment variables `PORTAL_WORKER` and `PORTAL_DB` to the sandbox Worker name and D1 database ID. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` for an account authorized to apply migrations and deploy that Worker. Set `SANDBOX_CONFIG` to the absolute path of the validated sandbox file.

Check the queue name and database binding in the [Worker configuration](../cloudflare.config.ts). Confirm that the account, Worker, database and configuration file all refer to the sandbox before building.

```powershell
pnpm exec cf build &&
  pnpm exec cf deploy --prebuilt --dry-run --secrets-file "$env:SANDBOX_CONFIG"
```

Check the preview against the sandbox D1, Queue, email and secret bindings. Apply migrations to that database. Deploy only after all migrations succeed.

```powershell
pnpm exec cf d1 migrations apply "$env:PORTAL_DB" &&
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
| `denied` | Remove private identifiers from the recorded GraphQL response before using it for a repository access denial in the [GitHub adapter](../test/network.ts). |
| `outsiderStatus` | Compare the REST status with the [non-collaborator case](../test/github.worker.test.ts). |
| `issue` | Check the rendered local mention against the [codec assertions](../test/codec.test.ts). The sample omits comments and redacts HTTPS URLs in rendered HTML. |
| `upload`, `completion` | Compare the first chunk’s status and range and the final status with the [Drive relay tests](../test/assets.worker.test.ts) and [browser upload fixture](../browser/local.ts). |
| `email` | This is the request status. The inbox check establishes delivery. Compare subject and link expectations with the [sign-in tests](../test/auth.worker.test.ts). |
| `refreshed` | The probe verifies access, expiry and renewed access. The file stores the pass flag. Check the [attachment proxy tests](../test/assets.worker.test.ts) when changing this behavior. |

Keep raw evidence private. Share only sanitized results with the tested commit and run date.

## Release to production

1. Keep `PORTAL_DEPLOY` disabled until the first release candidate passes sandbox acceptance. Repeat provisioning with production resources. Set the Actions secrets `PORTAL_CONFIG`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `PORTAL_DB`. Use the contents of the validated production file for `PORTAL_CONFIG`. Set the Actions variable `PORTAL_WORKER` to the production Worker name.
2. Review [pending migrations](../migrations). For a first deployment, check the candidate against a fresh database. For an upgrade, record a D1 recovery point and verify that both the live Worker and its replacement can use the migrated schema. Before [migration 0007](../migrations/0007_issue_creations.sql), check the live Node Sidecar writer. If it inserts by position, deploy a version that names the original seven columns and passes the [GitHub write tests](../test/github.worker.test.ts) on both schemas. The [issue creation handler](../src/issue-creation.ts) requires the new table and can go live only after migration.
3. Set the Actions variable `PORTAL_DEPLOY` to `true` when the candidate is ready. While enabled, pushes to `main` that trigger the Portal workflow can deploy once both `portal-verify` and `browser` pass. The workflow does not check the sandbox commit. For a single release, isolate the candidate push and disable the variable once its [deployment job](../../../.github/workflows/portal.yml) starts.
4. Match the deployed revision to the accepted candidate and confirm the build, migrations and deployment each succeed. Open the production origin and check sign-in and authenticated directory access. Remove temporary copies of secrets after verifying secure storage.

## Roll back a release

If release checks fail, disable `PORTAL_DEPLOY` and compare the deployed Worker version and applied migrations. Restore only a Worker compatible with the live D1 schema. Once the new issue handler has accepted a submission, a rollback must also preserve [request replay](../src/issue-creation.ts) and [receipt processing](../src/refresh.ts). An older Worker can write the migrated table yet consume the only copy of a receipt without restoring authorship. If no previous version supports both, retain the handler and fix the failure in place.

Evaluate writes since the recovery point before any database restore. Verify sign-in and directory access on the restored version. If the affected version accepted issue submissions, verify that retries return the original issue numbers and that Members retain their editing rights.

## Investigate an issue submission

Start with the Member and the original submission. If Portal returned a number, locate that issue in GitHub. The [creation handler](../src/issue-creation.ts) reserves each Member’s request ID before asking GitHub to create the issue. A receipt is the saved link between that submission and the confirmed issue. Portal stores it separately from the Node Sidecar. Use the [fault tests](../test/issue-create.worker.test.ts) to reproduce these cases without creating live issues.

| Observation | Next check |
| --- | --- |
| The browser lost the response | Resubmit unchanged input in the same open form. The [form](../web/threads.tsx) reuses the request ID when the submitted content matches the preceding submission. Different submitted content or a fresh form starts a new request. |
| Portal returns HTTP 409 on a retry | Check for different input under the same ID or a reservation that still lacks a receipt. Verify the GitHub outcome before starting another submission. |
| GitHub returned a number but D1 failed to save the receipt | If Queue accepted the creation message, check that the [consumer](../src/refresh.ts) saved the receipt. Until then, a retry can return HTTP 409. Once D1 has the receipt, repeating the original request returns the same number. |
| GitHub reports an error | Check the [gateway’s rejection classification](../src/github.ts). A definite rejection releases the reservation. An ambiguous outcome keeps it reserved. |
| GitHub has the issue but its author cannot edit it | For Proxied Authorship, check [Queue processing](../src/refresh.ts) for a repair from the creation message or stored receipt. For Direct Authorship, check the [bound External Identity](../src/collaboration.ts). Verify the original Member can edit and later assignments remain intact. |
| Queue rejects the send after D1 saves the receipt | Check [scheduled reconciliation](../src/reconcile.ts) and the [retry batch](../src/issue-creation.ts). Each run attempts the oldest pending submissions first. Verify delivery for the original issue once its submission reaches the batch. |
| Queue accepted the message but the notification is missing | Check the [consumer](../src/refresh.ts) for recipient eligibility, unread Root Thread state and email errors. An accepted message can leave the scheduled retry batch before the consumer sends mail. Check Queue retries for a processing failure. |
| Portal requests an admin check | Neither D1 nor Queue confirmed retention of the mapping. Establish the author and assignments independently of the editable issue body. Preserve the existing issue while investigating. |

Clients outside the browser must reuse the same request ID and input for the same Member to replay a submission. Each request that omits the ID starts a separate operation.
