# Portal operations

After [local verification](../README.md#local-verification), run the commands in PowerShell 7 from `projects/portal`. Start with an isolated sandbox. The probe writes to Drive and sends real email.

## Provision one environment

Use a separate inventory for each environment. Record resource identifiers, owners and shared dependencies privately. Follow the rows in order to provision. For teardown, stop traffic and deployments, drain pending work, confirm data retention with the owner and follow the last column in order. Retain shared resources and remove only this environment's access and bindings.

| Resource | Provision | Teardown |
| --- | --- | --- |
| Cloudflare account and DNS | Activate Workers Paid. Use a zone with full DNS setup. Universal SSL covers the apex and single-level subdomains. Workers Custom Domains manage certificates per hostname. | Retain the shared zone and account. Cancel a dedicated subscription after removing its resources. |
| Custom Domain | Reserve the hostname from `ORIGIN`. The [Worker configuration](../cloudflare.config.ts) binds it at deployment and disables workers.dev and preview URLs. | Remove the Custom Domain binding and verify removal of its managed DNS record. |
| Worker and Queue | Choose `PORTAL_WORKER`, create the Queue named `<worker>-events` and verify the Worker becomes its consumer on deployment. | Delete the Queue consumer first, then the Worker, then the Queue. |
| D1 | Create an empty database and record its ID as `PORTAL_DB`. | Delete the database after preserving required backups. |
| Email Sending | Verify a dedicated sending subdomain and choose its sender address. | Remove the sending subdomain. Inspect remaining DNS records and delete only confirmed environment-owned residue, including any `_dmarc.<subdomain>` TXT record. Retain shared mail policy. |
| GitHub | Create a private organization repository for the sandbox. Install the [GitHub App](#github-app) only on the environment's repository. | Uninstall the App, revoke dedicated tokens, keys and client secrets, then delete the dedicated App and disposable sandbox repository. Retain production history. |
| Google Drive | Obtain the [Google grant](#google-drive) and create a dedicated root Folder through that client. | Match the root Folder, its contents and trashed Assets to the environment by ID. Permanently delete only confirmed objects. Revoke the dedicated grant and delete the dedicated OAuth client. |
| Deployment credentials | Record `CLOUDFLARE_ACCOUNT_ID` and issue a scoped `CLOUDFLARE_API_TOKEN` for D1 migrations, Worker deployment, Queue consumer management and Custom Domain binding in the target zone. | Revoke dedicated API tokens, remove environment-specific Actions secrets and variables, and delete temporary configuration and probe files. Retain encrypted recovery material for the lifetime of backups. |

### GitHub App

Grant read-only access to metadata and contents and read/write access to discussions, issues and organization projects. Enable expiring user tokens. Set the callback to `ORIGIN/callback` and the webhook to `ORIGIN/webhook`. Subscribe to `discussion`, `discussion_comment`, `issues` and `issue_comment`.

### Google Drive

Enable the Drive API and request offline access with only the `drive.file` scope. Use Production mode for long-lived access: External Testing grants with this scope expire after seven days. Provide an application home page and a privacy policy link for External publishing or brand verification.

## Prepare private configuration

Store both layers as JSON objects with string values outside the checkout in an operator-only directory. GitHub Actions secrets are write-only. Retain the validated fifteen-field `PORTAL_CONFIG` in an external encrypted vault so you can recover the original `KEY`.

| Required fields | Values |
| --- | --- |
| `ORIGIN`, `OWNER` | The canonical HTTPS origin in the form `https://<hostname>` and the email address of the first admin. |
| `FROM`, `SENDER` | An address on the verified sending subdomain and its display name. |
| `REPO`, `INSTALLATION` | The organization’s private repository and its GitHub App installation ID. Copy GitHub’s `full_name` exactly, including case. [Boards](../src/boards.ts) query the organization and [webhooks](../src/events.ts) compare the full name. |
| `CLIENT`, `CLIENT_SECRET`, `APP_KEY` | The GitHub App client ID, client secret and RSA private key in PEM format. |
| `KEY`, `WEBHOOK` | Two independently generated random secrets of at least 32 characters each. Set the GitHub App webhook secret to the exact `WEBHOOK` value. Back up `KEY` and keep it stable across deployments. Changing it invalidates existing sessions, unused Invites, pending email and GitHub verifications and the fingerprints used to match repeated Contribution and Folder submissions. Existing External Identity tokens also require the original key for decryption. |
| `DRIVE_CLIENT`, `DRIVE_SECRET`, `DRIVE_REFRESH`, `DRIVE_ROOT` | The Google OAuth client ID and secret, offline refresh token and ID of the dedicated root Folder created through the same application. |

Use `PORTAL_SETTINGS` for these three fields only. An unset value, empty string or `{}` selects all [defaults](../operator.ts). Partial objects inherit omitted defaults. Supply positive base-10 safe integer strings for both limits.

| Optional field | Meaning |
| --- | --- |
| `MAX_BYTES` | Maximum size of one Asset in bytes. |
| `GRACE` | Seconds an Orphan Asset must remain unreferenced before it qualifies for trashing. |
| `LOCALE` | A JSON string following the [locale schema](../src/core.ts). Set `lang` for the document language, `signIn` for the email link, `invite` for the invitation subject and `code` for the verification subject. Map [English interface strings](../src/copy.ts) in `ui` and upstream names and descriptions in `taxonomy`. Keep private taxonomy in the authenticated map. |

Load the two JSON strings into the corresponding environment variables from private storage. Set `$merged` and `$hostname` to unused absolute file paths in the private directory. Run in a fresh PowerShell session.

```powershell
try {
  node operator.ts "$merged" "$hostname"
  if ($LASTEXITCODE -ne 0) { throw "Configuration preparation failed" }
} finally {
  Remove-Item Env:PORTAL_CONFIG, Env:PORTAL_SETTINGS -ErrorAction SilentlyContinue
}
```

The first file contains all eighteen Worker bindings with a PKCS#8 RSA key. The second holds the hostname derived from `ORIGIN`. Keep both private and delete them after use. On failure discard any partial output created by this run.

## Deploy the sandbox

Prepare the sandbox files above. Set the four Cloudflare environment variables from the inventory. Confirm the account, Worker, D1 database and Queue belong to the sandbox. Build and preview in the same session:

```powershell
$env:SANDBOX_CONFIG = $merged
$env:PORTAL_DOMAIN = Get-Content -Raw -LiteralPath $hostname -ErrorAction Stop
if (!$env:PORTAL_DOMAIN) { throw "Missing sandbox hostname" }
pnpm exec cf build
if ($LASTEXITCODE -ne 0) { throw "Sandbox build failed" }
```

Check routing in the emitted Worker configuration. The only Custom Domain must match the prepared hostname and both default URL flags must be false. The dry run previews bindings separately.

```powershell
$worker = Get-Content -Raw -LiteralPath '.cloudflare/output/v1/workers/default/worker.config.json' -ErrorAction Stop |
  ConvertFrom-Json -ErrorAction Stop
if ($worker.domains.Count -ne 1 -or $worker.domains[0] -cne $env:PORTAL_DOMAIN -or
    $false -ne $worker.workersDev -or $false -ne $worker.previewUrls) {
  throw "Unexpected Worker routing"
}
pnpm exec cf deploy --prebuilt --dry-run --secrets-file "$env:SANDBOX_CONFIG"
```

Continue only after a successful preview matching the sandbox D1, Queue, email and secret bindings. For first use, apply the [Day 1 migrations](../migrations) in order to an empty database. They define Members and Groups, GitHub identities, Node Sidecars, storage, events and submission receipts. Deploy only after all migrations succeed.

```powershell
if (!$env:PORTAL_DOMAIN) { throw "Missing sandbox hostname" }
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

The probe creates a Folder under `DRIVE_ROOT`, uploads a test file, trashes it and permanently deletes both test objects. If interrupted, check that root and trash for the run’s `portal-probe-` Folder and test file before repeating the probe. When it requests email verification, use only a new message delivered to `OWNER` for this run. Check its six-digit subject code and sign-in link before typing `received`. If no new message arrives, end the probe and investigate delivery. The probe then polls the original attachment URL for expiry for up to 20 minutes.

Accept a run only after the command exits successfully and creates the output file. For fixture updates, match each field to the behavior it establishes.

| Output | Evidence and test destination |
| --- | --- |
| `denied` | Remove private identifiers from the recorded GraphQL response before using it for a repository access denial in the [GitHub fake](../test/github-fake.ts). |
| `outsiderStatus` | Compare the REST status with the [non-collaborator case](../test/github.worker.test.ts). |
| `issue` | Check the rendered local mention against the [codec assertions](../test/codec.test.ts). The sample omits comments and redacts HTTPS URLs in rendered HTML. |
| `upload`, `completion` | Compare the first chunk’s status and range and the final status with the [Drive relay tests](../test/assets.worker.test.ts) and [shared Drive fake](../test/drive-fake.ts). |
| `grant`, `folder` | Confirm the sole OAuth scope is `drive.file`. Check creation, private `appProperties.portalId` lookup, the expected parent and untrashed state. Compare with [Folder recovery](../test/drive.worker.test.ts). |
| `asset` | Check private ID lookup for the completed upload and `files.get` results for `parents` and `trashed` before and after trashing. Both `asset` and `folder` must record a successful DELETE followed by GET returning 404. Compare with [Drive reconciliation](../src/drive-recovery.ts). |
| `email` | This is the request status. The inbox check establishes delivery. Compare subject and link expectations with the [sign-in tests](../test/auth.worker.test.ts). |
| `refreshed` | The probe verifies access, expiry and renewed access. The file stores the pass flag. Check the [attachment proxy tests](../test/assets.worker.test.ts) when changing this behavior. |

Keep raw evidence private. Share only sanitized results with the tested commit and run date.

## Release to production

1. Keep the Actions variable `PORTAL_DEPLOY` disabled until sandbox acceptance passes. Provision production separately. Store the production core and optional settings as separate Actions secrets named `PORTAL_CONFIG` and `PORTAL_SETTINGS`. Set secrets `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `PORTAL_DB`, and variable `PORTAL_WORKER` from the inventory.
2. Check the [Day 1 schema](../migrations) against an empty database for the first deployment. For later releases, record a D1 recovery point and verify that both Worker versions support the proposed schema and pending messages.
3. Match the target revision to the accepted candidate and check for pending runs. Set `PORTAL_DEPLOY` to `true`. Matching pushes to `main` and manual runs of the [Portal workflow](../../../.github/workflows/portal.yml) on `main` can deploy after both `portal-verify` and `browser` pass. For a single release, isolate that run and disable the variable once deployment starts.
4. Confirm build, migration and deployment success for the accepted revision. Verify sign-in and authenticated directory access on the production Custom Domain.

**Settings-only release**: Validate the new settings with the vaulted core. Replace only `PORTAL_SETTINGS`, then dispatch the workflow manually on `main` under the same release checks. Use `{}` to restore defaults.

## Upgrade an enabled deployment

The [workflow at `0b5998e`](https://github.com/GFMFA/gfmfa/blob/0b5998e/.github/workflows/portal.yml) passes a single secret to the [validator at `0b5998e`](https://github.com/GFMFA/gfmfa/blob/0b5998e/projects/portal/operator.ts). After splitting secrets, never rerun a pre-split workflow run. It uses its original revision and silently defaults missing settings. Redeploy with `workflow_dispatch` on current `main` or complete the older workflow rollback below.

1. Set `PORTAL_DEPLOY` to `false`. Confirm every active or queued production deployment has finished or been cancelled.
2. Retrieve the validated eighteen-field backup. Move only the three runtime fields into [settings](#prepare-private-configuration). If `MAX_BYTES` or `GRACE` used non-decimal syntax accepted by that validator, convert each such value to a positive base-10 integer string preserving its exact numeric value. Prepare the split files locally. Compare all eighteen merged fields privately against the backup. Require numeric equality for converted limits and byte-for-byte equality for every other value, including `KEY`.
3. Save the split core and optional settings to the corresponding Actions secrets. Verify the production Cloudflare API token can apply Worker Custom Domain bindings in the target zone.
4. Keep `PORTAL_DEPLOY` disabled through the merge and its checks. Once they pass, follow [Release to production](#release-to-production) from the start. Enable deployment only at step 3 and dispatch the workflow on `main`.

**Older workflow rollback**: Repeat the deployment freeze and drain. Restore the complete merged eighteen-field payload with the original `KEY` to `PORTAL_CONFIG` before restoring the older workflow. Complete the [compatibility checks](#roll-back-a-release) before enabling an eligible push to `main`. Verify Custom Domain routing and default URL exposure after rollback.

## Roll back a release

Disable `PORTAL_DEPLOY` and compare the deployed Worker revision with the applied migrations. Restore only a version that understands the live schema, [submission receipts](../src/submissions.ts), [queued messages](../src/refresh.ts) and [Drive intents](../src/drive-recovery.ts). Otherwise fix the failure in place. A database restore cannot undo provider writes. Account for every external change since the recovery point before restoring D1.

Verify sign-in and directory access. Check that keyed retries return the original nodes, authors can edit their Contributions and interrupted Drive writes converge on the next scheduled run.

## Investigate a Contribution

Start with the acting Member, request ID and GitHub node or Root Thread number. The [submission store](../src/submissions.ts) covers issues, discussions, comments and replies under both authorship modes. Use the [Worker fault tests](../test/contributions.worker.test.ts) to reproduce failures without publishing live content.

| Observation | Next check |
| --- | --- |
| The browser lost the response | Retry in the same unchanged [form](../web/shared.tsx). Editing, even back to the original text, or confirming success starts a new request. API clients must reuse the same Member, request ID and input. Omitting the ID makes every creation independent. |
| HTTP 409 | Check for changed input, an unresolved reservation or a conflicting write. A [definite rejection](../src/github.ts) releases the reservation. If the outcome is ambiguous, verify GitHub before starting another request. A creation reservation never expires automatically. For changes to an existing node, a complete GitHub scan releases unconfirmed locks older than one hour. Verify the live body, state and Local Assignments before retrying; releasing the lock does not replay the change. |
| `receipt_failed` | Check whether the [queue consumer](../src/refresh.ts) restored the mapping from the private message. A retry can return 409 until D1 has the confirmed node. |
| `followup_pending` or missing editing rights | Check Node Sidecar repair and discussion labels. For Direct Authorship verify the bound External Identity. For Proxied Authorship verify the authenticated receipt. Confirm the original Member can edit and newer Local Assignments remain intact. |
| `enqueue_failed` or `ack_failed` | Check the least recently attempted pending receipts on the [scheduled run](../src/reconcile.ts). It retries up to 50, including notifications for edits, assignments, issue state and board changes. Check Queue retries, recipient eligibility and unread Root Thread state if email is missing after acceptance. |
| `recovery_required` or an admin warning | The Contribution exists but neither D1 nor Queue confirmed retention of its receipt. Preserve the GitHub node. Establish authorship and assignments independently of editable Markdown. Do not resubmit. |

## Recover a Drive write

A `drive_pending` event means Drive confirmed a change but D1 still needs repair. Check the Portal ID, the configured OAuth application and the [six-hour schedule](../cloudflare.config.ts). [Reconciliation](../src/drive-recovery.ts) checks interrupted transitions after one hour. Conflicting changes return HTTP 409 while the intent is outstanding.

- **Upload or Folder creation** — Probe the original upload or retry the unchanged Folder request with the same ID. Check Drive for the private `appProperties.portalId` using the same application. Only a unique, untrashed match of the correct kind under the expected parent can be linked. If the final chunk failed, the client can probe the original session for the accepted offset without taking another transfer's lock. Before removing a seven-day-old placeholder, reconciliation checks for a completed object. A recovered Asset follows the usual [reachability rules](adr/0003-asset-lifetime.md).
- **Move, restore or trash** — Compare `parents` and `trashed` with the intended placement. Library root and inline-only Assets share the physical Drive root. Confirm D1 reflects the live state before attempting another change.
- **Permanent purge** — Only a pending purge treats a Drive 404 as confirmation. If the file survives in trash, verify it returns to the trash list before deciding whether to purge again. If Drive reports a surviving untrashed file, recovery restores active status at its observed parent and restarts grace for an unplaced Asset.

Each scheduled run checks one page of Folders marked with the private `portalKind=folder` property under managed parents. Only Folders missing both local identifiers and showing no live children are eligible for permanent removal. Keep the Drive tree exclusive to Portal: the `drive.file` grant cannot see arbitrary files added manually. A failed repair is reported after unrelated maintenance runs.

If a lookup is incomplete, ambiguous or denied, verify application access and inspect the matching objects before intervening. Never create a replacement to clear a pending intent.

## Check outbound email

A failed [single-recipient Invite](../src/governance.ts) send removes the new Invite and its default Group assignments. A failed [sign-in send](../src/auth.ts) removes the new challenge and cooldown so the Member can retry immediately. If the provider accepted the message, check delivery separately and allow the normal 60-second sign-in interval.
