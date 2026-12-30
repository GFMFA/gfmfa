# Operate HQ

Only the infrastructure operator runs these procedures. Use the existing trusted channel to verify people and coordinate incidents. Keep raw data, addresses, codes, internal identifiers and private Space details out of tickets and chat transcripts. Inspect underlying data only for recovery, faults or severe escalation. An Org Admin's role does not authorize inspection of an unjoined private Space.

## Run a command

In `projects/hq`, set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `HQ_D1_ID` for the intended installation. Use a token scoped to the necessary [D1 queries](https://developers.cloudflare.com/api/d1/methods/query/) and, for cold transfers, [R2 reads](https://developers.cloudflare.com/api/r2/objects/methods/get/) or [writes](https://developers.cloudflare.com/api/r2/objects/methods/put/). Set `HQ_R2_BUCKET` for these transfers. The local tool reads its own environment. A CLI login alone does not supply its token. Match `HQ_MAINTENANCE` to the deployed Worker version before submitting a job.

Pipe one JSON object to `pnpm --silent ops`. This PowerShell 7 helper preserves nested receipts and reports command failures.

```powershell
function Invoke-HqOperation([hashtable] $Request) {
    $reply = $Request | ConvertTo-Json -Depth 12 -Compress | pnpm --silent ops
    if ($LASTEXITCODE -ne 0) { throw 'HQ command failed. Inspect the error before retrying.' }
    $reply | ConvertFrom-Json
}

$status = Invoke-HqOperation @{ action = 'status' }
$status
```

Compare `installation` with the private inventory. `paused` reflects the database gate only. Check the deployed maintenance setting separately. After a new installation, record its identifier before relying on the gate.

- `status`, `pause`, `audit`, `catalog`, `export`, `check`, `stage` and `result` return directly.
- Other actions return a job ID. The scheduled Worker claims one job at a time. Keep its minute trigger active. Poll with the same ID until `state` is `done` or `failed`. Read `output` before proceeding. A queued job expires after three minutes. A missing result for a running job requires investigation.
- If a receipt is missing, compare the current status, audit, backup catalog and the original commit evidence. A timeout alone cannot tell you whether a change committed.

```powershell
$job = Invoke-HqOperation @{ action = 'snapshot' }
$receipt = Invoke-HqOperation @{ action = 'result'; id = $job.id }
$receipt
```

Run that example only when you want a fresh snapshot. Repeat just the `result` call while the job is queued or running. Use the same receipt procedure for every job below.

## Handle a service failure

| Symptom | Action and return condition |
| --- | --- |
| Verification or invitation mail is missing | Check the sender domain, [sending limits](https://developers.cloudflare.com/email-service/platform/limits/) and [delivery events](https://developers.cloudflare.com/email-service/reference/troubleshooting/). Confirm the minute trigger runs. HQ defers daily quota failures and retries eligible transient failures. After expiry request a new code or revoke and reissue an invitation. Confirm inbox receipt with the recipient. Existing sessions keep their current authority. |
| Drive refuses new data | Check the account quota and File limit. Keep reading and downloading available. Free capacity through authorized deletion or raise the account limit. Verify a new sample before resuming uploads. |
| Previews, downloads or uploads fail | Check token renewal, the grant, the dedicated root and its permissions. Keep text, listings, independent logical copies and metadata cleanup available. Verify upload, thumbnail and range reads on a controlled File. Never delete originals by hand to repair a listing. |
| R2 refuses a write | Check bucket access and ledger continuity. Protected changes wait for a confirmed record. Ordinary work and D1-only force-sign-out remain available. Keep expired items inaccessible. After recovery verify the next cleanup, snapshot and any outstanding outcomes. Use emergency suspension for an urgent revocation. |

## Suspend access in an emergency

1. Block ordinary traffic at the Cloudflare edge for **both** hosts. Include every path and any existing media URLs. Verify denial with an existing session and a fresh range request. Keep operator access and scheduled work available.
2. Set `$member` to the affected Member's verified UUID. Run `Invoke-HqOperation @{ action = 'pause'; subject = $member }`. Check `status` for `paused` and the matching `incident`. Leave the edge block in place.
3. For a compromised inbox, wait for R2. Verify the acting Org Admin independently. Submit `@{ action = 'revoke'; orgAdmin = $orgAdmin; verified = $true }` with their UUID. Require a completed receipt with the affected Member and committed revision. Use the sole Org Admin procedure below if revoking would leave none.
4. Reopen only after the incident is resolved. A forced sign-out ends old sessions but an active Member with the same inbox can sign in again.

## Recover a Member

For a routine email change the Member verifies both inboxes in personal settings. For permanent loss, an active Org Admin checks identity over an existing route independent of the proposed address. Refuse unverified claims. Where possible, arrange handover first. A private Space with no remaining Members becomes inaccessible permanently.

The Org Admin deactivates the Member, verifies the new inbox through the reactivation flow, then reactivates the same identity. The Member returns without the old roles, follows or private memberships. A current Space Manager can add them back after unarchiving if necessary.

### Sole Org Admin

If a safe session still works, appoint a trusted peer first. Otherwise the operator verifies identity out of band and pauses the affected Member as above. Use a stable operator UUID recorded in the private inventory. Have the password manager supply the new address in `$address`. Use a private shell and keep the code out of shell history.

```powershell
$claim = @{ member = $member; operator = $operator; email = $address; verified = $true }
$job = Invoke-HqOperation ($claim + @{ action = 'start' })
```

Check the receipt. Obtain the dedicated recovery code via the verified channel. Never request a sign-in code. Submit the same verified claim with the recovery code, then clear the local value.

```powershell
$code = Read-Host -MaskInput 'Recovery code'
try {
    $job = Invoke-HqOperation ($claim + @{ action = 'complete'; code = $code })
} finally {
    Remove-Variable -Name code
}
```

Require a completed receipt and `canReopen`. Recovery retains the same active Org Admin, ends prior sessions and resets private access. If confirmation fails, inspect the recorded outcome before requesting a fresh code.

## Inspect governance changes

Use `Invoke-HqOperation @{ action = 'audit'; after = $revision }` with an integer lower bound. Zero starts at the first retained record. Compare actions and opaque targets in the relevant interval. Keep the result private. Organization records survive Space disposal. Space records and their notices do not. A restore can lose D1-only audit entries after its recovery point.

## Keep recovery points

After bootstrap, check `Invoke-HqOperation @{ action = 'catalog' }` each backup day. Expect a complete recovery point for the current UTC date after a successful sweep. HQ retains up to seven distinct daily snapshots. A manual snapshot replaces that day's earlier point. Erasure can retire a snapshot sooner. Investigate missing days before relying on the remaining copies.

A logical backup covers Member identities, collaboration data, binary metadata and both audit scopes. The R2 ledger records later restrictions independently. Google Drive holds the only originals. Keep irreplaceable originals separately. A cold copy cannot replace the ledger or recover missing file bytes.

### Export and check a cold copy

1. Agree on the external location, cadence and key recovery at handoff. Use a fresh path outside Cloudflare and Google Drive. Keep a random 32-byte key in the password manager, separate from the file. Supply it to this process as base64 in `HQ_COLD_KEY`. Keep it out of Worker secrets.
2. Choose an available ID from `catalog`. Export it to `$file`, then check the file on an isolated machine with the same key. The offline check needs no Cloudflare access.
3. Compare the ID, cutoff and digest with the original receipt. Reject mismatches and incomplete copies. Protect all receipts. Rehearse an isolated restore before relying on the copy.

```powershell
$source = Invoke-HqOperation @{ action = 'export'; id = $id; file = $file }
$verified = Invoke-HqOperation @{ action = 'check'; file = $file }
```

## Recover a database

Keep ordinary traffic blocked at the edge and stop other writers. Keep the original R2 ledger intact. A snapshot or a Time Travel bookmark alone cannot prove which later changes must survive.

### Establish the last authoritative revision

1. Save the required catalog receipt before switching databases. On the original D1, run `Invoke-HqOperation @{ action = 'pause'; subject = 'transfer' }`. Verify the paused installation and incident.
2. Submit `@{ action = 'checkpoint' }`. Save the completed receipt's `output.proof` as `$proof`. The checkpoint binds the installation and revision to a verified ledger head. If the source is unavailable or any result is uncertain, stay closed. Recover authoritative evidence before attempting a restore.
3. Set the deployed Worker and the operator process to `HQ_MAINTENANCE=closed`. Confirm the deployed setting independently of D1. Confirm that the old deployment cannot write. Keep the scheduled operator path available. Choose one of the following procedures.

### Restore a logical snapshot

1. Apply the schema to a fresh empty D1. Point the closed Worker and operator at it with the original R2 bucket. Keep the old database paused. Run `Invoke-HqOperation @{ action = 'pause'; subject = 'restore' }` on the target. Check for revision zero and the restore incident.
2. Use the complete unmodified receipt from the source catalog as `$source`. For a verified cold copy, instead run `$source = Invoke-HqOperation @{ action = 'stage'; file = $file }`. Staging writes private, decrypted parts under a fresh `cold/` prefix. Successful import removes those parts. Verify expiry of abandoned imports.
3. Submit `@{ action = 'restore'; source = $source; proof = $proof }`. The database stays closed during validation, import, replay and expiry. On partial import, isolate that database and retry with a fresh empty target after resolving the cause. Keep a single authoritative writer.

### Recover after D1 Time Travel

Use this path only with both hosts independently blocked and the deployment maintenance setting still closed. Time Travel can roll the database gate back to an open state.

1. Preserve the current bookmark and the transfer proof. Use [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) to identify the intended bookmark in this installation. Check it against the incident time and schema.
2. Inspect `pnpm exec cf d1 time-travel restore $env:HQ_D1_ID --bookmark $bookmark --dry-run`. Only for an authorized rollback, run the same command without `--dry-run` and confirm the selected database. Preserve the provider's recovery receipt.
3. Verify the maintenance setting and the scheduled Worker. Submit `@{ action = 'bookmark'; proof = $proof }`. HQ pauses the recovered database, invalidates old credentials and replays committed restrictions. An unfinished incident or incompatible bookmark needs a verified earlier point or a fresh logical restore.

### Evaluate the result

- A successful restore enforces later purges, disposals and revocations, preserves independent copies and applies the original Trash deadlines. Keep the original database and retired writers isolated.
- After recovery, the catalog excludes previous online snapshots. Keep the original receipts. HQ retains the old objects until a verified replacement publishes. An erasure during replay or later invalidates prior copies immediately. Confirm the next sweep removes retired objects. Keep the independent ledger and the external cold copy.
- If the receipt reports `needsRecovery`, use that UUID as `$member` for the sole Org Admin procedure. The database is already paused. A restored email change invalidates the old address. A peer Org Admin handles other affected Members through verified recovery.
- Use a recovery point less than 30 days old at reopening. If that window ends during isolation or account recovery, restore a newer point. The ledger alone cannot exclude an intervening Trash event that expired during an outage.
- On a missing part, check its digest against the original manifest. On a ledger gap, conflicting outcome, unexpected head or missing roster, verify the original data and the writer boundary. If evidence is incomplete, stay closed. Never infer rejection from a timeout or a missing row in an older database. Never edit the gate or ledger to bypass a refusal.

## Reopen

1. Check the completed incident or recovery receipt and confirm `canReopen` on the intended installation. Keep the external block. Submit `@{ action = 'reopen' }` and check its receipt. HQ checks the latest ledger head and D1 revision again.
2. Require `paused` to be false. Restore the deployment setting to `open` on the verified bindings if necessary. Keep both hosts restricted to controlled checks. Test a fresh authorized session and denial of affected old sessions and media URLs. After database recovery, check old invitations and codes, the sealed bootstrap, current Org Admin access, deleted targets and revoked private access.
3. Recheck scheduled work and create a fresh snapshot after database recovery. Confirm its catalog entry. Keep old databases and backup material under the operator's recovery and retention controls. Restore ordinary traffic only after the checks pass.
