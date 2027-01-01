# Release HQ

Merges to `main` matching the push paths in [the HQ workflow](../../../.github/workflows/hq.yml) run typecheck, build, unit tests, Chromium browser tests, D1 migrations, and a Worker deploy that keeps existing Cloudflare Worker secrets intact. First-time provisioning, database cutover, and secret rotation run locally from `projects/hq`.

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

## Clean-sheet D1 cutover gate

The Worker fails closed with HTTP `503` whenever the `installation` metadata table is missing or holds an incompatible `schema_version`. Before merging any breaking schema rewrite into `main`:

1. Set the `hq` GitHub Environment variable `HQ_MAINTENANCE` to `closed` and dispatch [the HQ workflow](../../../.github/workflows/hq.yml) so both origins stop serving traffic before the cutover begins.
2. Provision a fresh empty D1 database or reset an unbootstrapped D1 database, update `HQ_D1_ID` in the `hq` Environment when switching databases, and confirm the R2 bucket's 90-day lifecycle expiration rule covers `backups/`.
3. Merge the schema change to `main` so [the HQ workflow](../../../.github/workflows/hq.yml) applies [migrations](../migrations/) and deploys the closed Worker against the new schema.
4. Confirm `status` via [the operator guide](operations.md) reports the expected `schemaVersion`, set `HQ_MAINTENANCE` back to `open`, dispatch [the HQ workflow](../../../.github/workflows/hq.yml), and have `OWNER` complete verified-email bootstrap if starting from an empty database.

## Continuous deployment

Only changes to HQ runtime, build or migration inputs trigger automatic deployment. Browser checks also run on ready pull requests that change their fixtures, shared dependency files or the workflow. Test-only and workflow-only merges do not deploy. When a root dependency or lockfile change alters the HQ build without touching an HQ push path, dispatch the HQ workflow on `main` after review. Update the push paths when adding a new build input.

[The HQ workflow](../../../.github/workflows/hq.yml) gates every `main` deploy on HQ typecheck, build, unit tests, Chromium browser tests, and a built-binding check. It deploys using the `hq` GitHub Environment, restricted to `main`, and runs `cf deploy --prebuilt --no-provision --force` without `--secrets-file` so Cloudflare preserves all Worker secrets.

Store non-public deployment handles in the `hq` GitHub Environment as secrets so public repository logs never expose them: `CLOUDFLARE_API_TOKEN` (scoped to HQ Workers, D1, R2 read, Email Sending read, and the target zone's routes and DNS), `HQ_D1_ID`, `HQ_R2_BUCKET`, `ORIGIN`, `MEDIA_ORIGIN`, `MAX_BYTES`, and `ORG_SHORT_NAME`. Keep `CLOUDFLARE_ACCOUNT_ID` at the repository level for shared Cloudflare projects. Never store `KEY`, `OWNER`, `FROM`, `DRIVE_ROOT`, or Google OAuth secrets in GitHub.

During an incident or storage replacement, set the `hq` Environment variable `HQ_MAINTENANCE` to `closed` and dispatch [the HQ workflow](../../../.github/workflows/hq.yml). Keeping `HQ_MAINTENANCE=closed` in the Environment ensures subsequent merges to `main` stay closed until you complete [the operator guide](operations.md) and return the variable to `open`.

## Secret rotation and manual deploy

To rotate any Worker secret, build locally with the active production settings and run `pnpm exec cf deploy --prebuilt --no-provision --secrets-file $secretsFile`. Delete the temporary secrets file immediately after deployment and verify live access on both origins.
