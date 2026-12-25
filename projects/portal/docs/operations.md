# Portal operations

Complete [local verification](../README.md#local-verification) first, then run these commands in PowerShell 7 from `projects/portal`. Validate changes in an isolated sandbox before touching production because live checks create GitHub issues, upload Drive files, and send email.

## Provision one environment

Keep a private inventory per environment with resource IDs, owners, and shared dependencies. Follow the Provision column in order when creating an environment. For teardown, stop traffic and deployments, drain pending work, confirm retention with the owner, and follow the Teardown column in order.

| Resource | Provision | Teardown |
| --- | --- | --- |
| Cloudflare account and DNS | Enable Workers Paid on a zone with full DNS setup. Workers Custom Domains manage TLS certificates per hostname. | Retain shared account and zone resources. Cancel a dedicated subscription only after removing its resources. |
| Custom Domain | Reserve the hostname from `ORIGIN`. [cloudflare.config.ts](../cloudflare.config.ts) binds it on deploy and disables `workers.dev` and preview URLs. | Remove the Custom Domain binding and confirm its managed DNS record is removed. |
| Worker and Queue | Choose `PORTAL_WORKER`, create the Queue `<worker>-events`, and confirm the Worker binds as its consumer on deploy. | Remove the Queue consumer, delete the Worker, then delete the Queue. |
| D1 | Create an empty database and record its ID as `PORTAL_DB`. | Export required backups, then delete the database. |
| Email Sending | Verify a dedicated sending subdomain and choose the sender address. | Remove the sending subdomain and confirmed environment-owned DNS residue while retaining shared mail policy. |
| GitHub | Create a private organization repository initialized with a commit on the default branch. Install the [GitHub App](#github-app) only on that repository. | Uninstall the App, revoke its keys and secrets, and delete a disposable sandbox repository. Retain production history. |
| Google Drive | Obtain the [Google Drive grant](#google-drive) and create one dedicated root directory through that OAuth client. | Confirm the root directory and flat Asset files belong to this environment by ID, delete confirmed test objects, revoke the grant, and delete the dedicated OAuth client. |
| Deployment credentials | Record `CLOUDFLARE_ACCOUNT_ID` and issue a scoped `CLOUDFLARE_API_TOKEN` for D1 migrations, Worker deploy, Queue consumer management, and Custom Domain binding. | Revoke dedicated API tokens, clear environment secrets and variables, and remove temporary local files. |

### GitHub App

Grant read-only access to repository metadata and contents, and read/write access to discussions, issues, and organization projects. Set the OAuth callback to `ORIGIN/callback` and the webhook URL to `ORIGIN/webhook`. Subscribe to `discussion`, `discussion_comment`, `issues`, and `issue_comment`. Portal uses the OAuth token only in memory during callback to read `/user` and never stores user tokens.

### Google Drive

Enable the Google Drive API and request offline access with only the `https://www.googleapis.com/auth/drive.file` scope. Publish the OAuth app to Production mode so refresh tokens do not expire after seven days.

## Reset an early deployment

Resetting a pre-redesign environment onto the consolidated [Day 1 schema](../migrations/0001_portal.sql) starts a clean D1 database and fresh Queue state while keeping existing GitHub discussions, issues, and project boards intact. Existing Portal Members, Assignments, Node Sidecars, and Asset metadata do not migrate in place. Members reactivate on the new baseline and link their External Identities to reclaim native GitHub Contributions.

1. Set `PORTAL_DEPLOY` to `false` and wait for active workflow runs to finish.
2. Remove the old Custom Domain or pause incoming traffic, then drain or recreate `<worker>-events` so pre-reset Queue messages with legacy receipt formats do not reach the Day 1 consumer.
3. Export the legacy D1 database into an operator-only encrypted directory or vault-backed path, and verify the export exited cleanly and produced a non-empty SQL file before proceeding:

```powershell
pnpm exec cf d1 export "$env:PORTAL_DB" --remote --output "$backupSqlPath"
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $backupSqlPath) -or (Get-Item -LiteralPath $backupSqlPath).Length -eq 0) {
  throw "D1 backup failed or is empty"
}
```

4. Record the existing `DRIVE_ROOT` ID and archive any early Drive files externally if needed before re-uploading them as clean Assets.
5. Provision a fresh empty D1 database, update `PORTAL_DB` to the new database ID, remove the obsolete `GRACE` field from `PORTAL_SETTINGS`, apply `migrations/0001_portal.sql`, and deploy.

## Prepare private configuration

Store both JSON layers outside the checkout in an operator-only directory. Keep a vaulted copy of the validated 15-field `PORTAL_CONFIG` so `KEY` can always be recovered.

| Required `PORTAL_CONFIG` field | Value |
| --- | --- |
| `ORIGIN`, `OWNER` | Canonical HTTPS origin formatted as `https://<hostname>`, plus the email address of the first admin. |
| `FROM`, `SENDER` | Verified sending subdomain address and display name. |
| `REPO`, `INSTALLATION` | Exact case-sensitive `owner/repo` full name and GitHub App installation ID. |
| `CLIENT`, `CLIENT_SECRET`, `APP_KEY` | GitHub App client ID, client secret, and RSA private key in PEM format. |
| `KEY`, `WEBHOOK` | Two independent random secrets of at least 32 characters each. Match `WEBHOOK` to the GitHub App webhook secret. Keep `KEY` stable across deployments; rotating it invalidates active sessions, unused Invites, pending verification challenges, and submission fingerprints. |
| `DRIVE_CLIENT`, `DRIVE_SECRET`, `DRIVE_REFRESH`, `DRIVE_ROOT` | Google OAuth client ID and secret, offline refresh token, and the dedicated root directory ID created by that client. |

Use `PORTAL_SETTINGS` only for the two optional runtime overrides below. Unset, empty string, or `{}` selects defaults from [operator.ts](../operator.ts).

| Optional `PORTAL_SETTINGS` field | Value |
| --- | --- |
| `MAX_BYTES` | Positive base-10 safe integer string setting the maximum size of one Asset in bytes, defaulting to `5368709120`. |
| `LOCALE` | JSON string matching the [locale schema](../src/core.ts) with optional `lang`, `signIn`, `invite`, `code`, `ui` keys from [src/copy.ts](../src/copy.ts), and authenticated `taxonomy` map. |

Load `PORTAL_CONFIG` and `PORTAL_SETTINGS` in a fresh PowerShell session, point `$merged` and `$hostname` to unused absolute paths in the private directory, and run [operator.ts](../operator.ts):

```powershell
try {
  node operator.ts "$merged" "$hostname"
  if ($LASTEXITCODE -ne 0) { throw "Configuration preparation failed" }
} finally {
  Remove-Item Env:PORTAL_CONFIG, Env:PORTAL_SETTINGS -ErrorAction SilentlyContinue
}
```

On success, `$merged` contains all 17 Worker bindings with a PKCS#8 RSA key and `$hostname` contains the hostname parsed from `ORIGIN`. On failure, `operator.ts` deletes partial outputs and prints only the non-sensitive layer and stage without printing secret values or output paths. Reported stages include `PORTAL_CONFIG: invalid JSON`, `PORTAL_CONFIG: invalid field ORIGIN`, `PORTAL_SETTINGS: unexpected field`, `PORTAL_SETTINGS.LOCALE: invalid schema`, `PORTAL_CONFIG.APP_KEY: expected RSA private key`, and `Output path error: file already exists`.

## Deploy the sandbox

Set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `PORTAL_WORKER`, and `PORTAL_DB` for the sandbox. Build the prebuilt output, verify Custom Domain routing, and dry-run before applying migrations and deploying:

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
pnpm exec cf deploy --prebuilt --dry-run --secrets-file "$env:SANDBOX_CONFIG"
```

After the preview matches the sandbox D1, Queue, Email Sending, and 17 secret bindings, apply the consolidated migration and deploy:

```powershell
pnpm exec cf d1 migrations apply "$env:PORTAL_DB" &&
  pnpm exec cf deploy --prebuilt --secrets-file "$env:SANDBOX_CONFIG"
```

Open `ORIGIN`, activate the first admin with `OWNER`, a verification code, a nickname, and a real name, then open **Members** and confirm the profile appears.

## Acceptance evidence

Run every applicable sandbox command before release alongside [local verification](../README.md#local-verification):

| Change | Sandbox command |
| --- | --- |
| Initial deployment, deployment workflow, or configuration change | `pnpm run verify:deployment` |
| Provider adapter or boundary fake change | `pnpm run probe` with every affected target: `github`, `drive`, `attachments` |
| Both | Run `verify:deployment` and all affected probe targets. |

Set `SANDBOX_CONFIG` to the 17-field `$merged` file and `CONFIRM_SANDBOX` to the exact case-sensitive sandbox `REPO`. Confirm privately that `DRIVE_ROOT`, `ORIGIN`, and `OWNER` belong to the same sandbox. Optionally set `PROBE_OUTPUT` to a fresh private path to save allowlisted JSON evidence.

### Verify the deployment

Wait at least 60 seconds after the previous sign-in request for `OWNER`, then run `pnpm run verify:deployment`. The command checks GitHub taxonomy, root Contents readability, `.github/ISSUE_TEMPLATE`, open organization Projects v2 boards, exclusive `drive.file` scope, a flat 1-byte resumable upload and deletion under `DRIVE_ROOT`, `ORIGIN` reachability, and `/auth/start` for `OWNER`. Confirm the inbox message matches the printed UTC timestamp, includes a six-digit code in the subject, and links to `ORIGIN` before typing `received`.

### Probe upstream contracts

Pass one or more targets, such as `pnpm run probe github drive`:

- **GitHub**: verifies [src/codec.ts](../src/codec.ts) serializes mentions to fullwidth `＠local` with zero GitHub `user-mention` anchors in rendered `bodyHTML`. Cleanup deletes the temporary issue and accepts closure only on explicit permission denial.
- **Drive**: uploads a 262,145-byte file in two resumable chunks directly under `DRIVE_ROOT`, verifies HTTP `308` with `Range: bytes=0-262143`, confirms `appProperties.portalId` lookup, verifies `parents` equals `[DRIVE_ROOT]` and `trashed` is `false`, and confirms `DELETE` followed by HTTP `404`.
- **Attachments**: requires `ATTACHMENT_ISSUE` pointing to a sandbox issue whose body contains one private GitHub image. The probe reads `bodyHTML` via [src/attachments.ts](../src/attachments.ts), waits up to 20 minutes for signed URL expiry returning `401`, `403`, or `404`, and verifies a fresh read refreshes the same path to `200` or `206`.

### Interpret the evidence

| Section | Verified fields and consumer |
| --- | --- |
| `deployment` | Mandatory passes: `taxonomy` and `contents` verify [src/upstream.ts](../src/upstream.ts). `driveFileOnly` and `driveRoundTrip` verify flat [src/drive.ts](../src/drive.ts) access under `DRIVE_ROOT`. `origin`, `email`, and manual `inbox` confirm sign-in delivery for [src/auth.ts](../src/auth.ts). Presence flags: `templates` reports whether `.github/ISSUE_TEMPLATE` exists, where a 404 after a readable root produces `false` and passes. `statusBoard` reports whether an open organization Projects v2 board has a `Status` field, where `false` also passes. |
| `github` | `marker` and `mentionFree` verify non-pinging mention rendering for [src/codec.ts](../src/codec.ts); `closed` records whether cleanup fell back to issue closure. |
| `drive` | `upload` checks `status: 308`, `range: "bytes=0-262143"`, and 2xx `completion`. `asset` checks `lookup: true`, `parentMatched: true`, `trashed: false`, 2xx `deleteStatus`, and `getStatus: 404`. Both match [test/drive-fake.ts](../test/drive-fake.ts) and [src/storage.ts](../src/storage.ts). |
| `attachments` | `initial`, `expired`, and `refreshed` match [src/attachments.ts](../src/attachments.ts) and [test/assets.worker.test.ts](../test/assets.worker.test.ts). |

## Release to production

1. Keep Actions variable `PORTAL_DEPLOY` set to `false` until sandbox acceptance passes.
2. Provision production separately and store secrets `PORTAL_CONFIG`, `PORTAL_SETTINGS`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `PORTAL_DB`, plus variable `PORTAL_WORKER`. Match the two JSON secret layers to [Prepare private configuration](#prepare-private-configuration).
3. For an initial deployment, verify `PORTAL_DB` is an empty database ready for [migrations/0001_portal.sql](../migrations/0001_portal.sql). For later updates, export a D1 backup and verify schema and Queue compatibility between the running and candidate revisions.
4. Confirm `main` matches the accepted candidate commit and no unrelated `Portal` workflow runs are queued. Set `PORTAL_DEPLOY` to `true`, dispatch [portal.yml](../../../.github/workflows/portal.yml) on `main`, and set `PORTAL_DEPLOY` back to `false` as soon as the release run starts so concurrent pushes cannot deploy unaccepted commits.
5. After `portal-verify`, `browser`, and `deploy` succeed, verify sign-in and authenticated access on the production Custom Domain.

## Roll back a release

Set `PORTAL_DEPLOY` to `false` and inspect the deployed revision against applied D1 migrations, [src/confirmations.ts](../src/confirmations.ts) receipts, and [src/storage.ts](../src/storage.ts) states. Redeploy only a revision compatible with the live D1 schema. Because restoring D1 cannot undo external GitHub or Drive writes, account for external changes since the backup before restoring D1.

## Investigate a Contribution

Start with the acting Member, `requestId`, and GitHub node ID or thread number.

| Observation | Action |
| --- | --- |
| Browser lost response | Retry submitting the unchanged form in [web/shared.tsx](../web/shared.tsx). Editing any field or confirming success generates a fresh `requestId`. |
| HTTP 409 on creation | The `requestId` matches different input or an unresolved creation reservation. Inspect GitHub before starting a new submission. |
| `receipt_failed` or `followup_pending` | Check Queue delivery in [src/refresh.ts](../src/refresh.ts) and scheduled retries in [src/reconcile.ts](../src/reconcile.ts) for Sidecar authorship, initial Assignments, or discussion labels. |
| `enqueue_failed`, `outbox_failed`, or `ack_failed` | Scheduled reconciliation retries up to 50 pending `submissions` and 50 pending `outbox` notification entries per run. |
| `recovery_required` warning | GitHub confirmed the Contribution, but both D1 receipt storage and Queue enqueue failed. Keep the GitHub node and record authorship in D1 instead of resubmitting. |

## Recover a Drive write

A `drive_pending` event indicates Google Drive confirmed an upload completion or explicit admin physical purge while D1 failed to commit. Scheduled reconciliation in [src/storage.ts](../src/storage.ts) runs every six hours and converges stale intents past a one-hour lock window:

- **Interrupted upload**: The client can probe `POST /uploads/:id` or wait for scheduled recovery. Recovery queries Google Drive for `appProperties.portalId` under `DRIVE_ROOT`. A unique active file under `DRIVE_ROOT` activates immediately; an incomplete upload past seven days with no Drive object is deleted from D1.
- **Interrupted physical purge**: Recovery retries idempotent `DELETE` on Drive and verifies HTTP `404` before finalizing `status = 'purged'` and removing remaining Library Entries and avatar references. An interrupted purge never restores a deleted or purging Asset back to `active`.

## Check outbound email

A failed single-recipient Invite email in [src/governance.ts](../src/governance.ts) deletes the new Invite and its default Group rows atomically. A failed sign-in verification email in [src/auth.ts](../src/auth.ts) removes the new challenge and cooldown row so the Member can retry immediately. If Email Sending accepted the message, allow the 60-second cooldown before retrying and inspect provider delivery logs separately.
