# Operate HQ

Only the infrastructure operator runs these procedures. Use the existing trusted channel to verify people and coordinate incidents. Keep raw data, email addresses, verification codes, internal identifiers, and private Space details out of tickets and chat transcripts. Inspect underlying data only for recovery, fault investigation, or severe escalation. An Org Admin's role does not authorize inspection of an unjoined private Space.

## Run a command

In `projects/hq`, set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `HQ_D1_ID` for the intended installation. Use a token scoped to [D1 queries](https://developers.cloudflare.com/api/d1/methods/query/) and, for backup or restore commands, [R2 object reads](https://developers.cloudflare.com/api/r2/objects/methods/get/) and [writes](https://developers.cloudflare.com/api/r2/objects/methods/put/). Set `HQ_R2_BUCKET` for `backup` and `restore`. Set `HQ_MAINTENANCE=closed`, `ORIGIN`, and `MEDIA_ORIGIN` when running `restore` or `sanitize` so the CLI confirms both live origins return HTTP `503` before writing to D1.

Pipe one UTF-8 JSON object to `pnpm --silent ops`. Every command runs synchronously and returns its JSON result directly without an asynchronous job queue.

```powershell
function Invoke-HqOperation([hashtable] $Request) {
    $reply = $Request | ConvertTo-Json -Depth 12 -Compress | pnpm --silent ops
    if ($LASTEXITCODE -ne 0) { throw 'HQ command failed. Inspect the error before retrying.' }
    $reply | ConvertFrom-Json
}

$status = Invoke-HqOperation @{ action = 'status' }
$status
```

Compare `installation` and `schemaVersion` with the private inventory. `paused` reflects the D1 gate only. Check the deployed `HQ_MAINTENANCE` setting separately.

| Action | Purpose |
| --- | --- |
| `status` | Inspect `installation`, `schemaVersion`, `paused`, `incident`, `epoch`, and `auditSeq`. |
| `pause` | Close the D1 gate for `maintenance`, `transfer`, `restore`, or an affected Member UUID. |
| `reopen` | Reopen the D1 gate after completing maintenance, recovery, and manual verification. |
| `audit` | Read D1 audit records with sequence number greater than `after`. |
| `backup` | Export one consistent gzipped JSON snapshot to `backups/YYYY-MM-DD.json.gz` in R2. |
| `restore` | Import a verified `.json.gz` snapshot from R2 `key` or local `file` into an empty paused D1 under `HQ_MAINTENANCE=closed`, then run `sanitize`. |
| `sanitize` | Clear all ephemeral credentials, invitations, challenges, proofs, upload transfers, and draft handles, and scrub expired Trash items under `HQ_MAINTENANCE=closed`. |
| `start`, `complete` | Run verified email recovery for the sole Org Admin while paused. |

## Handle a service failure

| Symptom | Action and return condition |
| --- | --- |
| Verification or invitation mail is missing | Check the sender domain, [sending limits](https://developers.cloudflare.com/email-service/platform/limits/), and [delivery events](https://developers.cloudflare.com/email-service/reference/troubleshooting/). Confirm the 5-minute Cron trigger runs. HQ defers daily quota failures and retries transient failures. After expiry, request a new code or revoke and reissue an invitation. |
| Drive refuses new data | Check the account quota and File limit. Reading, downloads, listings, logical copies, and metadata cleanup remain available. Free capacity through authorized deletion or raise the account limit, then verify a sample upload. |
| Previews, downloads, or uploads fail | Check OAuth token renewal, the grant, `DRIVE_ROOT`, and its permissions. Text collaboration, directory listings, logical copies, and metadata cleanup remain available. Never delete Google Drive originals by hand to repair a listing. |
| R2 refuses a write | Check bucket access and permissions. Member requests never write to R2, so governance, email, Trash expiry, and binary garbage collection keep working. After R2 recovers, run `Invoke-HqOperation @{ action = 'backup' }` or wait for the next scheduled daily snapshot. |

## Suspend access in an emergency

1. Set the `hq` GitHub Environment variable `HQ_MAINTENANCE` to `closed` and dispatch the HQ workflow, or block both hosts at the Cloudflare edge. Verify denial on both the application and media origins.
2. Run `Invoke-HqOperation @{ action = 'pause'; subject = $member }` where `$member` is the affected Member's verified UUID. Confirm `paused` is `true` in `status`.
3. For a compromised Member when another Org Admin is active, have the peer Org Admin deactivate the Member normally once traffic is controlled. For the sole Org Admin, follow the sole Org Admin procedure below.

## Recover a Member

For a routine email change, the Member verifies both inboxes in personal settings. For permanent inbox loss, an active Org Admin verifies identity over an existing channel independent of the proposed address, deactivates the Member, verifies the new inbox through the reactivation flow, and reactivates the same identity. The Member returns without prior roles, follows, or private Space memberships.

### Sole Org Admin

If a safe session still works, appoint a trusted peer Org Admin first. Otherwise verify the holder out of band, pause the installation for their UUID, and record a stable operator UUID in the private inventory.

```powershell
$claim = @{ member = $member; operator = $operator; email = $address; verified = $true }
Invoke-HqOperation ($claim + @{ action = 'start' })
```

Wait for the 5-minute scheduled Worker sweep to deliver the dedicated recovery code to `$address`. Obtain that code through the verified channel. Never accept a normal sign-in code. Submit the completion command and clear the local code variable immediately.

```powershell
$code = Read-Host -MaskInput 'Recovery code'
try {
    Invoke-HqOperation ($claim + @{ action = 'complete'; code = $code })
} finally {
    Remove-Variable -Name code
}
```

Recovery keeps the same active Org Admin identity, ends all prior sessions, revokes issued invitations, resets private Space access without snooping, and records `operator-recovery` and `change-email` in D1 audit logs.

## Inspect governance changes

Use `Invoke-HqOperation @{ action = 'audit'; after = $seq }` with a non-negative integer sequence cursor. Zero starts from the first retained audit record. Organization records survive Space disposal. Space records and their notices do not.

## Backups and retention

After bootstrap, the scheduled Worker writes one daily gzipped JSON snapshot of all durable relational tables to R2 at `backups/YYYY-MM-DD.json.gz` using UTC dates. Snapshots omit all ephemeral credentials, invitations, verification challenges, identity proofs, upload transfers, draft binary handles, and unsent authentication email jobs. The private R2 bucket's native 90-day lifecycle rule expires older objects automatically.

Run `Invoke-HqOperation @{ action = 'backup' }` at any time to capture a fresh snapshot for the current UTC date. You may download any `backups/YYYY-MM-DD.json.gz` file directly from R2 for offline safekeeping without custom decryption tools. Google Drive holds the only binary originals, so keep irreplaceable originals separately.

## Recover a database

Keep `HQ_MAINTENANCE=closed` deployed on both hosts and stop other writers before any database recovery. Export `HQ_MAINTENANCE=closed` in your operator shell as well.

### Path 1: Point-in-time recovery within 30 days using D1 Time Travel

1. Inspect the intended bookmark with [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) and run `pnpm exec cf d1 time-travel restore $env:HQ_D1_ID --bookmark $bookmark --dry-run`.
2. After confirming the target database and bookmark, run `pnpm exec cf d1 time-travel restore $env:HQ_D1_ID --bookmark $bookmark`.
3. Pause the restored database with `Invoke-HqOperation @{ action = 'pause'; subject = 'restore' }` if Time Travel rolled back an open gate.
4. Run `Invoke-HqOperation @{ action = 'sanitize' }` to invalidate all restored sessions, media sessions, media grants, invitations, verification challenges, identity proofs, upload transfers, draft handles, and unsent authentication email jobs, and to scrub Trash items past 30-day expiry.

### Path 2: Cold restore past 30 days or onto a fresh D1 database from R2

1. Provision a fresh empty D1 database, apply [migrations](../migrations/) with `pnpm exec cf d1 migrations apply $env:HQ_D1_ID`, and point the closed Worker and `HQ_D1_ID` at it.
2. Pause the empty target database with `Invoke-HqOperation @{ action = 'pause'; subject = 'restore' }`.
3. Run `Invoke-HqOperation @{ action = 'restore'; key = 'backups/YYYY-MM-DD.json.gz' }` (or pass `file = 'C:\path\to\backup.json.gz'` for a local copy). HQ verifies gzip integrity, schema version, row counts, and SHA-256 checksum, imports all durable tables in foreign-key order, restores `audit_log` sequence numbering, checks `PRAGMA foreign_key_check` for zero violations, and runs `sanitize`. If a restore fails mid-import, `incident` remains `restore-incomplete` and `reopen` refuses to open the database; provision a fresh empty D1 database and repeat from step 1.

### Required pre-reopen manual check

Restoring an earlier Time Travel bookmark or daily R2 snapshot rolls D1 state back to that recovery point without mechanical ledger replay. Before opening HQ to general member traffic, put a temporary Cloudflare WAF allowlist rule on both `ORIGIN` and `MEDIA_ORIGIN` restricting access to the operator and verifying Org Admin, reopen the D1 gate and `HQ_MAINTENANCE=open` behind that allowlist, and have the Org Admin sign in fresh to review and reapply every urgent post-recovery-point change:

- Member deactivations, email changes, or Org Admin role revocations.
- Private Space member removals, Space Manager dismissals, or open-to-private Space conversions.
- Permanent Space disposals or immediate sensitive content purges.

Because Google Drive originals are not mirrored by HQ, restored relational rows whose Drive original was permanently deleted after the recovery point stay valid in D1 while downloads of those missing originals fail cleanly with HTTP `404` unavailable without disrupting other Posts, Drive listings, or new uploads.

## Reopen

1. Confirm `status` shows the expected `installation`, `schemaVersion`, and a completed recovery state (not `restore-incomplete`).
2. Run `Invoke-HqOperation @{ action = 'reopen' }` and confirm `paused` is `false`.
3. Set `HQ_MAINTENANCE` back to `open` in the `hq` GitHub Environment and dispatch the HQ workflow while keeping the temporary Cloudflare edge allowlist active until the pre-reopen manual check finishes.
4. Remove the temporary Cloudflare edge allowlist once the Org Admin finishes reapplying urgent post-recovery-point changes.
5. Verify a fresh sign-in session, denial of old sessions and old media URLs, expected Org Admin access, and one fresh snapshot via `Invoke-HqOperation @{ action = 'backup' }`.
