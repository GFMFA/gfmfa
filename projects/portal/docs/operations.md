# Portal operations

Pass local verification first, then run these commands in PowerShell 7 from `projects/portal`. Validate changes in an isolated sandbox before touching production because live checks create GitHub issues, upload Drive files, and send email.

## Provision one environment

Keep a private inventory per environment with resource IDs, owners, and shared dependencies. Follow the Provision column in order when creating an environment. For teardown, stop traffic and deployments, drain pending work, confirm retention with the owner, and follow the Teardown column in order.

| Resource | Provision | Teardown |
| --- | --- | --- |
| Cloudflare account and DNS | Enable Workers Paid on a zone with full DNS setup. Workers Custom Domains manage TLS certificates per hostname. | Retain shared account and zone resources. Cancel a dedicated subscription only after removing its resources. |
| Custom Domain | Reserve the hostname from `ORIGIN`. [cloudflare.config.ts](../cloudflare.config.ts) binds it on deploy and disables `workers.dev` and preview URLs. | Remove the Custom Domain binding and confirm its managed DNS record is removed. |
| Worker and Queue | Choose `PORTAL_WORKER`, create the Queue `<worker>-events`, and confirm the Worker binds as its consumer on deploy. | Remove the Queue consumer, delete the Worker, then delete the Queue. |
| D1 | Create an empty database and record its ID as `PORTAL_DB`. | [Save a SQL backup](#save-a-sql-backup) if retention is required, then delete the database. |
| Email Sending | Verify a dedicated sending subdomain and choose the sender address. | Remove the sending subdomain and confirmed environment-owned DNS residue while retaining shared mail policy. |
| GitHub | Create a private organization repository initialized with a commit on the default branch. Install the [GitHub App](#github-app) only on that repository. | Uninstall the App, revoke its keys and secrets, and delete a disposable sandbox repository. Retain production history. |
| Google Drive | Obtain the [Google Drive grant](#google-drive) and create one dedicated root directory through that OAuth client. | Confirm the root directory and flat Asset files belong to this environment by ID, delete confirmed test objects, revoke the grant, and delete the dedicated OAuth client. |
| Deployment credentials | Record `CLOUDFLARE_ACCOUNT_ID` and issue a scoped `CLOUDFLARE_API_TOKEN` for D1 migrations, Worker deploy, Queue consumer management, and Custom Domain binding. | Revoke dedicated API tokens, clear environment secrets and variables, and remove temporary local files. |

### GitHub App

Grant read-only access to repository metadata and contents, and read/write access to discussions, issues, and organization projects. Set the OAuth callback to `ORIGIN/callback` and the webhook URL to `ORIGIN/webhook`. Subscribe to `discussion`, `discussion_comment`, `issues`, and `issue_comment`. Portal uses the OAuth token only in memory during callback to identify the linked GitHub account and never stores user tokens.

### Google Drive

Enable the Google Drive API and request offline access with only the `https://www.googleapis.com/auth/drive.file` scope. Publish the OAuth app to Production mode so refresh tokens do not expire after seven days.

## Prepare private configuration

Portal merges two JSON layers, required `PORTAL_CONFIG` and optional `PORTAL_SETTINGS`, into Worker secret bindings. The exact field schema, defaults, and binding list live in [operator.ts](../operator.ts), [src/core.ts](../src/core.ts), [src/copy.ts](../src/copy.ts), and [cloudflare.config.ts](../cloudflare.config.ts).

Follow these operator requirements when assembling the two JSON files outside the checkout in an operator-only directory:

- **Vault `PORTAL_CONFIG`**: keep an encrypted copy so `KEY` can always be recovered. Rotating `KEY` invalidates active sessions, unused Invites, pending sign-in and OAuth challenges, and request idempotency fingerprints.
- **Map external credentials and identifiers**: populate GitHub App credentials (`CLIENT`, `CLIENT_SECRET`, `INSTALLATION`, `APP_KEY`), Google Drive OAuth credentials (`DRIVE_CLIENT`, `DRIVE_SECRET`, `DRIVE_REFRESH`), and email display name (`SENDER`). Match `WEBHOOK` to the GitHub App webhook secret, `REPO` to the exact case-sensitive `owner/repo` full name, `ORIGIN` to the canonical HTTPS Custom Domain origin, `FROM` to an address on the verified sending subdomain, `OWNER` to the first admin email, and `DRIVE_ROOT` to the dedicated directory created by that environment's Drive OAuth client.
- **Keep `PORTAL_SETTINGS` minimal**: leave it unset, empty, or `{}` unless overriding runtime defaults defined in [operator.ts](../operator.ts). When overriding `LOCALE`, encode its catalog JSON as a string value rather than a nested JSON object.

Load `PORTAL_CONFIG` and `PORTAL_SETTINGS` in a fresh PowerShell session, point `$merged` and `$hostname` to unused absolute paths in the private directory, and run [operator.ts](../operator.ts):

```powershell
try {
  node operator.ts "$merged" "$hostname"
  if ($LASTEXITCODE -ne 0) { throw "Configuration preparation failed" }
} finally {
  Remove-Item Env:PORTAL_CONFIG, Env:PORTAL_SETTINGS -ErrorAction SilentlyContinue
}
```

On success, `$merged` contains the normalized Worker secret bindings and `$hostname` contains the hostname parsed from `ORIGIN`. On failure, [operator.ts](../operator.ts) deletes partial outputs and reports only the non-sensitive layer and stage without printing secret values or output paths.

## Deploy the sandbox

Set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `PORTAL_WORKER`, and `PORTAL_DB` for the sandbox. Build the prebuilt output, verify Custom Domain routing and the D1 binding, and dry-run before applying migrations and deploying:

```powershell
$env:SANDBOX_CONFIG = $merged
$env:PORTAL_DOMAIN = Get-Content -Raw -LiteralPath $hostname -ErrorAction Stop
if (!$env:PORTAL_DOMAIN) { throw "Missing sandbox hostname" }
pnpm exec cf build
if ($LASTEXITCODE -ne 0) { throw "Sandbox build failed" }

$worker = Get-Content -Raw -LiteralPath '.cloudflare/output/v1/workers/default/worker.config.json' -ErrorAction Stop |
  ConvertFrom-Json -ErrorAction Stop
if ($worker.domains.Count -ne 1 -or $worker.domains[0] -cne $env:PORTAL_DOMAIN -or
    $false -ne $worker.workersDev -or $false -ne $worker.previewUrls) {
  throw "Unexpected Worker routing"
}
if (!$env:PORTAL_DB -or $worker.env.DB.type -cne 'd1' -or $worker.env.DB.id -cne $env:PORTAL_DB) {
  throw "Unexpected Worker D1 binding"
}
pnpm exec cf deploy --prebuilt --dry-run --secrets-file "$env:SANDBOX_CONFIG"
```

After the preview matches the sandbox D1, Queue, Email Sending, and secret bindings, apply migrations and deploy:

```powershell
pnpm exec cf d1 migrations apply "$env:PORTAL_DB" &&
  pnpm exec cf deploy --prebuilt --secrets-file "$env:SANDBOX_CONFIG"
```

Open `ORIGIN`, activate the first admin with `OWNER`, a verification code, a nickname, and a real name, then open **Members** and confirm the profile appears.

## Acceptance evidence

Run every applicable sandbox command before release alongside local verification:

| Change | Sandbox command |
| --- | --- |
| Initial deployment, deployment workflow, or configuration change | `pnpm run verify:deployment` |
| Provider adapter or boundary fake change | `pnpm run probe` with every affected target: `github`, `drive`, `attachments` |
| Both | Run `verify:deployment` and all affected probe targets. |

Set `SANDBOX_CONFIG` to the `$merged` file and `CONFIRM_SANDBOX` to the exact case-sensitive sandbox `REPO`. Confirm privately that `DRIVE_ROOT`, `ORIGIN`, and `OWNER` belong to the same sandbox. Optionally set `PROBE_OUTPUT` to a fresh private path to save the allowlisted JSON evidence produced by [probe.ts](../probe.ts).

### Verify the deployment

Wait at least 60 seconds after the previous sign-in request for `OWNER`, then run `pnpm run verify:deployment`. The probe verifies the GitHub App identity with an uncached `GET /app` and requires a nonempty slug. It records only `appBotLogin: true` for this check. It also checks GitHub taxonomy and repository contents, exclusive `drive.file` scope, a flat resumable Drive round-trip under `DRIVE_ROOT`, `ORIGIN` reachability, and sign-in delivery for `OWNER`. Confirm the inbox message matches the printed UTC timestamp, includes a six-digit code in the subject, and links to `ORIGIN` before typing `received`. Absent `.github/ISSUE_TEMPLATE` directories and absent Projects v2 status boards still pass.

### Probe upstream contracts

Pass one or more targets, such as `pnpm run probe github drive`:

- **GitHub**: verifies non-pinging mention rendering on GitHub. Cleanup deletes the temporary issue and accepts closure only on explicit permission denial.
- **Drive**: verifies multi-chunk resumable upload, `DRIVE_ROOT` parenting, private identifier lookup, and deletion against live Google Drive.
- **Attachments**: requires `ATTACHMENT_ISSUE` pointing to a sandbox issue whose body contains one private GitHub image. Expect up to 20 minutes while waiting for signed URL expiry before verifying refresh.

## Save a SQL backup

Schedule downtime because D1 cannot serve queries during export. Use the [D1 export API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/) with a D1 Write token to export the full schema and data. Keep polling until the export completes, then download the SQL file from `signed_url` into an operator-only encrypted directory. Proceed only after the export succeeds, the HTTP download completes successfully, and you verify that the nonempty SQL file restores the expected schema and data in an isolated database.

## Release to production

### Routine releases

A push to `main` affecting Portal or its shared inputs automatically runs the [Portal workflow](../../../.github/workflows/portal.yml), validates the candidate and builds it, applies D1 migrations, and deploys the Worker. Production runs share one concurrency group: newer releases can replace a pending run but do not cancel a running release. Pull requests verify changes without deploying. Use **Run workflow** on `main` to retry or release the current revision manually. Re-running an older Actions run instead uses its original commit and can redeploy an older revision; use a revert pull request for an intentional rollback.

Before merging changes, run the applicable [sandbox acceptance](#acceptance-evidence) checks. Keep routine schema and Queue changes compatible with the running and candidate revisions, since migrations precede Worker deployment. After a release, inspect the Actions run and verify sign-in and authenticated access on the production Custom Domain as appropriate.

### Provisioning and exceptional releases

For initial provisioning or an incompatible schema, Queue, or data change, pause automatic releases before merging that change. Disable the Portal workflow from GitHub Actions, cancel pending releases, and wait for any running release to finish (do not cancel an in-progress migration or deploy). Pause other merges until the exceptional release is verified. Stop traffic or drain pending work as necessary.

1. Record the accepted candidate SHA and provision the production resources separately if needed. Store secrets `PORTAL_CONFIG`, `PORTAL_SETTINGS`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `PORTAL_DB`, plus variable `PORTAL_WORKER`. Match the two JSON secret layers to [Prepare private configuration](#prepare-private-configuration).
2. For an initial deployment, verify `PORTAL_DB` is an empty database ready for [migrations/0001_portal.sql](../migrations/0001_portal.sql). Before an incompatible update, set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `PORTAL_DB` for production in your shell and [save a SQL backup](#save-a-sql-backup). Record a [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) bookmark with the database ID and running revision in the private inventory. The bookmark identifies a restore point within the plan's retention window, not a SQL backup:

```powershell
$result = pnpm exec cf d1 time-travel get-bookmark "$env:PORTAL_DB"
if ($LASTEXITCODE -ne 0) { throw "D1 bookmark lookup failed" }
$bookmark = ($result | ConvertFrom-Json -ErrorAction Stop).bookmark
if ([string]::IsNullOrWhiteSpace($bookmark)) { throw "Missing D1 bookmark" }
$bookmark
```

3. Prepare the required database or Queue changes, confirm the tip of `main` is the accepted SHA and that the repository verification passed, then re-enable the Portal workflow and manually dispatch it on `main`. Confirm the run shows the accepted SHA.
4. After the release succeeds, verify sign-in and authenticated access. Resume normal traffic and merges only after verifying the release or a compatible rollback.

## Roll back a release

Inspect the deployed revision against applied D1 migrations, [src/confirmations.ts](../src/confirmations.ts), and [src/storage.ts](../src/storage.ts). Prepare a revert compatible with the live D1 schema and Queue, merge it into `main`, and verify the resulting automatic release. If releases are paused, follow [Provisioning and exceptional releases](#provisioning-and-exceptional-releases) instead.

Restore D1 only if the data itself needs recovery. A restore overwrites the database in place. Stop writes, account for later D1 changes and GitHub or Drive writes that D1 cannot undo, and verify the target schema works with the Worker and Queue. Match `PORTAL_DB` to the production database ID and set `$bookmark` to the affected release's pre-deployment bookmark, not the revert's. Within the retention window, run:

```powershell
pnpm exec cf d1 time-travel restore "$env:PORTAL_DB" --bookmark "$bookmark"
if ($LASTEXITCODE -ne 0) { throw "D1 restore failed" }
```

Verify the restored data and reconcile external writes before resuming writes to D1.

## Investigate a Contribution

Start with the acting Member, submission identifier, and GitHub node ID or thread number. Inspect the implementation in [src/confirmations.ts](../src/confirmations.ts), [src/refresh.ts](../src/refresh.ts), [src/reconcile.ts](../src/reconcile.ts), and [web/shared.tsx](../web/shared.tsx) for exact log events and retry behavior.

| Observation | Action |
| --- | --- |
| Browser lost response before confirmation | Retry only from the same open, unchanged form without reloading the page so the client reuses the submission identifier. If the form was edited, reopened, or reloaded, check GitHub for an existing Contribution before submitting again. |
| Submission rejected as a conflict | The submission identifier matches different input or an unresolved creation reservation. Inspect GitHub for an existing Contribution before starting a new submission. |
| Persisted receipt or notification failed immediate delivery | Scheduled reconciliation retries persisted creation receipts and notification entries automatically. Confirm Queue delivery and scheduled runs succeed. |
| Both local persistence and direct Queue send failed for a notification | No durable retry record exists. Inspect the affected thread and notify impacted Members manually if needed. |
| Recovery-required warning after creation | GitHub confirmed the Contribution, but both local receipt storage and Queue handoff failed. Keep the GitHub node, avoid resubmitting, and preserve the acting Member, submission identifier, GitHub node, and original input so a maintainer can reconcile full Sidecar authorship, Assignments, mentions, discussion labels, and notifications. |

## Recover a Drive write

A deferred Drive-recovery log event indicates Google Drive confirmed a chunk transfer, upload completion, or explicit admin physical purge while D1 failed to commit. Inspect [src/storage.ts](../src/storage.ts) for exact recovery states and retry behavior:

- **Interrupted chunk or upload completion**: distinguish partial chunk progress from final completion before intervening. The client can resume or probe upload status, or scheduled reconciliation can inspect Drive under `DRIVE_ROOT` to activate completed files or prune abandoned upload sessions.
- **Interrupted physical purge**: scheduled reconciliation retries idempotent deletion on Drive until missing before finalizing purge state and removing remaining Library Entries and avatar references. An interrupted purge never restores a purging Asset to active.

## Check outbound email

Failed single-recipient Invite sends in [src/governance.ts](../src/governance.ts) and failed sign-in verification sends in [src/auth.ts](../src/auth.ts) compensate by deleting their newly created local rows so the actor can retry immediately. If Email Sending accepted a sign-in verification message, wait for the sign-in cooldown to expire before retrying; if it accepted a single-recipient Invite, share the Invite link directly or revoke and reissue it, and inspect provider delivery logs separately.
