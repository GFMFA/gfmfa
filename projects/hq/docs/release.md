# Release HQ

Use [continuous deployment](#continuous-deployment) for routine releases, including new D1 indexes. Follow the [D1 cutover procedure](#replace-an-incompatible-d1-schema) before merging a breaking schema change. Run local commands in `projects/hq`.

Keep a private inventory of the Cloudflare account, resource identifiers, domains, sender, Google OAuth grant, and operator custody outside this repository. Keep all credentials out of Git, build logs, and public issues.

## First installation

Provision one installation on Cloudflare Workers Paid with a dedicated D1 database and a private R2 Standard bucket. Keep R2 managed access (`r2.dev`) disabled and attach no custom domains to the bucket. Add one native R2 lifecycle expiration rule limited to the `backups/` prefix with a 90-day age limit so daily gzipped JSON snapshots expire automatically without retention code in HQ. See [R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).

### Build settings

Set these environment variables before running `pnpm exec cf build`. [Cloudflare configuration](../cloudflare.config.ts) bakes them into the Worker version.

| Setting | Requirement |
| --- | --- |
| `HQ_D1_ID` | D1 database UUID for this installation. |
| `HQ_R2_BUCKET` | Private R2 bucket name for this installation. |
| `ORIGIN`, `MEDIA_ORIGIN` | Distinct HTTPS origins on the same site, without trailing slashes, paths, or ports. Attach both as [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). |
| `HQ_MAINTENANCE` | `open` for normal operation, or `closed` while restoring or replacing storage. A closed D1 gate still denies traffic. |
| `MAX_BYTES` | Positive decimal integer in bytes within the operator's verified Drive limit. Defaults to 1 GiB. |
| `ORG_SHORT_NAME` | Optional short name without a trailing `HQ`. HQ appends a space and `HQ`. Leave empty for `HQ` alone. |

Exclude both hosts from shared HTML and media caching, and preserve the Worker's cache and security headers. Keep `workers.dev` and preview URLs disabled.

### Worker secrets

Supply a private JSON file with these string keys on the first deploy or during secret rotation. Use a separate local API token for [operator commands](operations.md).

| Secret | Value |
| --- | --- |
| `OWNER` | Lowercase email address authorized to establish the first Org Admin. |
| `KEY` | Fresh 256-bit secret for this installation. Keep it stable across ordinary releases because rotation invalidates outstanding verification codes and copy confirmations. |
| `FROM` | Sender address on a domain verified for [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/configuration/send-bindings/). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | Credentials for the operator's consumer Google Drive using External Production OAuth, [offline access](https://developers.google.com/identity/protocols/oauth2/web-server#offline), and the [drive.file scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). |
| `DRIVE_ROOT` | Dedicated empty Folder ID accessible under that grant, outside Trash, with `canAddChildren` enabled. |

Verify the Google Drive account's [storage quota and maximum upload size](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get) before raising `MAX_BYTES`. Keep unrelated originals outside `DRIVE_ROOT`.

### Initial deploy and bootstrap

Run these commands from `projects/hq` after verifying the target account and bindings:

1. Check pending schema changes in [migrations](../migrations/) with `pnpm exec cf d1 migrations list $env:HQ_D1_ID`, then apply them with `pnpm exec cf d1 migrations apply $env:HQ_D1_ID`. Confirm a second list returns empty.
2. Build and preview with `pnpm exec cf build` and `pnpm exec cf deploy --prebuilt --dry-run --no-provision`. Verify both custom domains, `DB`, `VAULT`, `MAINTENANCE`, `MAX_BYTES`, `ORG_SHORT_NAME`, static asset routing, and the 5-minute Cron trigger (`*/5 * * * *`).
3. Publish the inspected build with `pnpm exec cf deploy --prebuilt --no-provision --secrets-file $secretsFile`.
4. Verify a neutral invitation page on `/join/<uuid>`, `401` with `private, no-store` on unauthenticated media requests, and one scheduled Cron result after propagation.
5. Have the configured `OWNER` complete first sign-in to establish the sole initial Org Admin and Commons. A sealed installation stays sealed even if `OWNER` changes.

## Continuous deployment

The [HQ workflow](../../../.github/workflows/hq.yml) deploys pushes to `main` that change HQ source, assets, migrations or build configuration. Add new build inputs to its push paths. Test or workflow edits alone do not deploy. If a change to shared dependencies or the root lockfile affects the HQ build without matching a push path, review the change and dispatch the workflow on `main`.

The workflow runs typechecks, a build, unit tests and Chromium tests. Once they pass, it builds with production settings and verifies the D1 and R2 bindings, maintenance mode and upload limit. It applies pending D1 migrations before running `cf deploy --prebuilt --no-provision --force`. Cloudflare preserves existing Worker secrets because the workflow omits `--secrets-file`.

Restrict the `hq` GitHub Environment to `main`. Store `CLOUDFLARE_API_TOKEN`, `HQ_D1_ID`, `HQ_R2_BUCKET`, `ORIGIN`, `MEDIA_ORIGIN`, `MAX_BYTES` and `ORG_SHORT_NAME` as environment secrets. Scope the token to HQ Workers, D1, R2 read, Email Sending read and the target zone's routes and DNS. Share `CLOUDFLARE_ACCOUNT_ID` at the repository level. Keep [Worker secrets](#worker-secrets) out of GitHub.

For an incident or storage replacement, set the `hq` environment variable `HQ_MAINTENANCE` to `closed` and dispatch the workflow on `main`. Verify that both origins refuse traffic. Subsequent deployments stay closed until you set the variable to `open` and dispatch the workflow again. Follow the [operator guide](operations.md) before reopening.

## Replace an incompatible D1 schema

The Worker returns HTTP `503` if the `installation` table is missing or its `schema_version` is incompatible. Before merging a breaking schema change, close both origins as described above.

1. Provision a fresh D1 database or reset one that has never completed bootstrap. If you switch databases, update `HQ_D1_ID` in the `hq` environment. Confirm the R2 lifecycle rule expires `backups/` objects after 90 days.
2. Merge the schema change to `main`. Wait for the workflow to apply [migrations](../migrations/) and deploy the closed Worker.
3. Use the [operator guide](operations.md) to check that `status` reports the expected `schemaVersion`. Reopen both origins. For an empty database, have `OWNER` complete verified-email bootstrap.

## Secret rotation and manual deploy

To rotate any Worker secret, build locally with the active production settings and run `pnpm exec cf deploy --prebuilt --no-provision --secrets-file $secretsFile`. Delete the temporary secrets file immediately after deployment and verify live access on both origins.
