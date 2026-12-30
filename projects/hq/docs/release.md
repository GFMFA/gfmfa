# Release HQ

Merging a pull request leaves the deployed Worker unchanged. Use a reviewed revision and a separate release authorization. Keep both hosts restricted to the operator and controlled identities until the checks in the [release verification record](https://github.com/GFMFA/gfmfa/issues/107#issuecomment-8162802426) pass.

## Prepare one installation

Run the project commands below in `projects/hq`. Keep a private inventory of the revision, Cloudflare account, resource identifiers, sender, Google authorization and the people authorized to operate them. Keep credentials out of the repository, build logs and public evidence.

Use Workers Paid. Dedicate one D1 database and one private R2 bucket to the installation. Disable public R2 access. Preserve the objects under `ledger/` and `fences/` independently of snapshot rotation. Limit automatic expiry to temporary restore data under `cold/`. A one-day rule there clears abandoned imports. See [R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).

### Build settings

Set these in the build process. [Cloudflare configuration](https://developers.cloudflare.com/cf/projects/cloudflare-config/) binds the resulting values to the Worker version. Changing a shell variable after the build leaves existing versions unchanged.

| Setting | Required value |
| --- | --- |
| `HQ_D1_ID` | The database UUID. Check the account and installation before each migration. |
| `HQ_R2_BUCKET` | The private bucket name. A restore target needs the original ledger. |
| `ORIGIN`, `MEDIA_ORIGIN` | Distinct HTTPS origins on the same site. Use bare origins without a trailing slash, path or port. Verify that both hostnames can be attached as [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). |
| `HQ_MAINTENANCE` | Use `closed` while restoring or replacing storage. Use `open` for normal operation. A closed D1 gate still denies traffic. |
| `MAX_BYTES` | A positive decimal integer in bytes. Keep it within the operator's verified limit for a single File. The default is 1 GiB. |
| `ORG_SHORT_NAME` | Optional. HQ adds a space and `HQ`. Leave it empty for `HQ` alone. |

Check that the Worker name belongs to this installation. Exclude both hosts from shared HTML and media caching. Preserve the Worker's cache and security headers. Keep default Worker URLs and preview URLs disabled. Confirm that no alternate host exposes the application.

### Worker secrets

Supply a private JSON object with these string values through the release environment. Give the Worker only these secrets. Use a separate local token for operator actions.

| Name | Value |
| --- | --- |
| `OWNER` | Lowercase address of the person authorized to establish the first Org Admin. |
| `KEY` | A fresh, high-entropy secret for the installation. Keep it stable across ordinary releases. Rotation invalidates outstanding codes, cursors and copy confirmations. |
| `FROM` | Sender address on a domain configured for [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/configuration/send-bindings/). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | Credentials for the operator's consumer Google Drive. Use Production OAuth, [offline access](https://developers.google.com/identity/protocols/oauth2/web-server#offline) and the [drive.file scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). |
| `DRIVE_ROOT` | ID of the dedicated Folder. With the same grant, verify that it is accessible, outside Trash and allows adding children. A Folder ID alone grants no access. |

Check the Drive account's [storage quota and maximum upload size](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get). Upload and read back a known sample before relying on thumbnails or increasing the limit. Keep other originals outside this Folder.

## Validate the candidate

1. Confirm the intended account, Worker and bindings. Run the project and browser checks. Run `pnpm exec cf d1 migrations list $env:HQ_D1_ID` and review every pending migration. For an existing installation, record a verified recovery point before a schema change.
2. Run `pnpm exec cf d1 migrations apply $env:HQ_D1_ID --dry-run` to check arguments. For an authorized migration, repeat without `--dry-run`. A second list must return no pending migration. Keep traffic blocked until the schema matches the candidate.
3. Run `pnpm exec cf deploy --dry-run --no-provision`. Inspect the [build output](https://developers.cloudflare.com/cf/projects/) and compare both domains, the D1 ID, R2 name, maintenance mode, upload limit, asset routing, Email Sending binding and minute schedule with the inventory. A dry run cannot verify live ownership, credentials or DNS.
4. For an authorized release, set `$secretsFile` to the private JSON file. Publish the inspected build with `pnpm exec cf deploy --prebuilt --no-provision --secrets-file $secretsFile`. Confirm the deployed version, both domains and the [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/). A trigger change can take time to propagate. Verify one scheduled result.
5. Test both hosts with the expected maintenance state. When closed, fresh application and media requests must return 503. Follow the [operator guide](operations.md) for any recovery or revocation. When open, verify a neutral invitation page, a successful authorized session and rejection of an unauthenticated media request.

Use synthetic identities and separate storage for rehearsal. Disconnect them before first admission. With fresh final bindings, verify the authorized address once and check that it establishes exactly one Org Admin and Commons. A sealed installation stays sealed even if `OWNER` changes. Record release evidence privately and publish only sanitized observations.
