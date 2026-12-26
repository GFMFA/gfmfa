# Google Drive API v3 as storage for standalone Portal

Google documentation checked 2026-12-26. This assesses the REST API, not a deployed Worker or a chosen file layout.

**Private media is technically feasible; periodic backups require Google's express prior written consent.** The same `drive.file` grant can create and read uploaded media and archive files, but OAuth consent is not permission to use Drive for backups. The [Drive API terms][terms] explicitly cover backup of user or app content from a developer's app or project to Drive. They also restrict broad video distribution and use as a large-scale CDN replacement. The terms give no audience threshold or private-workspace exemption. Assess distribution scale even for authenticated viewers. [Create][files/create] · [Read][get]

## Who can access the files?

- **Per file, not per account.** [Drive scopes][api-specific-auth] classifies `drive.file` as non-sensitive. It covers files the app creates and specific files users open with or share with the app, for example through Google Picker. Publishing does not turn this into access to every existing file. Check `isAppAuthorized` and the acting user's capabilities; a known ID alone is insufficient. Drive can return `403 appNotAuthorizedToFile`. A file `404` may mean no read access rather than deletion. [File fields][files] · [Errors][handle-errors]
- **Production changes the audience.** An external, published app is available to Google Account users. Non-sensitive means simpler scope verification, not blanket exemption: review [brand verification and exceptions][prod] if showing an app name or logo on the consent screen. [Drive scopes][api-specific-auth]
- **Unattended access can stop.** Request [offline access][web], store the refresh token securely and use it for new short-lived access tokens. For external apps in Testing, refresh tokens expire in seven days with `drive.file`. The exception for basic identity scopes alone does not apply. Production removes that Testing deadline, not all expiry risks. Revocation, six months of non-use or exceeding 100 live refresh tokens per Google Account and OAuth client ID can invalidate a token. Plan for reauthorization. [Token expiration][oauth] · [Token storage][api-specific-auth]

**Portal implication:** If a Worker uses one Google identity on behalf of many Members, enforce Member access before serving bytes or previews. That identity shares one per-user budget across those requests. Separate Google users still share the project's limit. [File capabilities][files] · [Quotas][quotas]

## What limits traffic?

The [Drive quota guide][quotas] measures requests in **quota units**, not a uniform request count. Check the actual project in Quotas & System Limits: existing higher limits can differ. Google schedules a return to Standard limits for unenrolled projects and the start of Scaled Tier charges above daily allowances for April 1, 2027.

| REST API budget or operation | Published value [from Google][quotas] |
| --- | ---: |
| Per project per minute | 1,000,000 units |
| Per user per project per minute | 325,000 units |
| `files.get` metadata only | 5 units |
| `files.create` or `files.update` | 50 units |
| `files.list` | 100 units |
| `files.get?alt=media`, `files.download` or `files.export` | 200 units |

**Example, not a service guarantee:** With only 200-unit requests, the arithmetic ceilings are 1,625/minute for one user and 5,000/minute project-wide. Budget 2,000 units for ten separate range GETs at that method rate; Google does not specify separate range accounting. Count upstream calls, not viewers. Even errors such as 4xx and 5xx count against minute quotas. For rate-limit 403s and 429s, use bounded exponential backoff with jitter. Inspect the reason: waiting cannot grant missing file access or free full storage. [Quotas and retries][quotas] · [Error reasons][handle-errors]

**Download volume is ambiguous.** The [quota guide][quotas] lists **1 TiB per project per day**, resetting at midnight Pacific time, as **not yet enforced**. The [May 1, 2026 release note][release] says Workspace users can egress **1 TB per day**. These differ in units, attribution and enforcement wording. Use the detailed guide for project planning, verify effective limits before rollout and assume neither unlimited downloads nor a guaranteed allowance per user.

**Uploads and copies have a separate ceiling.** Google documents 750 GB per Google Workspace user per day across My Drive and all shared drives, including copies. The first upload crossing the limit can finish; further uploads and copies are blocked until 24 hours have passed. A copy is limited to 750 GB. The guide does not establish the same daily figure for consumer accounts. [Drive limits][quotas]

## Moving large files through a Worker

- **Upload:** [`files.create`][files/create] accepts any valid media MIME type (send the actual type, not literal `*/*`) and lists 5,120 GB maximum; the [quota guide][quotas] calls it 5 TB. Check [`about.maxUploadSize` and `storageQuota`][about] for the account. Simple uploads carry bytes only; multipart adds metadata. Google recommends these for files up to 5 MB and resumable upload for larger files or unreliable links. [Upload guide][manage-uploads]
- **Recover:** A resumable session URI expires after one week. Use multiples of 256 KiB except for the final chunk. After interruption query session status: resume after the bytes acknowledged by `308` and `Range` (none if absent), restart on session `404`, finish on `200` or `201`. Do not infer progress from bytes sent by the Worker. [Resumable uploads][manage-uploads]
- **Seek:** For uploaded audio, video or PDF bytes, check `capabilities.canDownload` and send an authorized `GET /drive/v3/files/{fileId}?alt=media` with, for example, `Range: bytes=500-999`. A proxy should forward the requested range, stream the actual response and preserve its status and relevant headers such as `Content-Range`, `Content-Length` and `Content-Type`. Test the returned interval rather than assuming every response is partial. [Downloads][manage-downloads] · [`files.get`][get]
- **Distinguish export:** Exporting a native Workspace document does not support partial download; `files.export` limits exported content to 10 MB. That is not a limit on downloading an uploaded PDF or a Portal-generated archive. [Download and export guide][manage-downloads]

**Latency and concurrency remain measurement questions.** The [quota][quotas], [performance][perf], [upload][manage-uploads] and [download][manage-downloads] guides give no general simultaneous-transfer ceiling, sustained bytes/second, per-file hot-download threshold or time-to-first-byte guarantee for this path. The 100-call batch limit is not a concurrency limit; media uploads, downloads and exports cannot be batched. Google documentation does not establish Workers request size, execution or connection limits.

**Proposed check:** Compare direct Drive and proxied transfers of the same test files. Increase concurrent readers and writers under one identity, then several. Record median and p95 time to first byte, seek latency, sustained bytes/second, retry counts and 403/429 reasons. Include repeated seeks on one file and a mid-upload disconnect. Verify Worker limits separately before setting a file cap or promising playback performance.

## What previews can Portal use?

Drive can [generate thumbnails for common types][thumb]. The [File resource][files] distinguishes availability from access:

| Field | Meaning for the proxy [from the File reference][files] |
| --- | --- |
| `hasThumbnail` | A thumbnail exists, not necessarily accessible to the app. |
| `thumbnailLink` | Only available with content access. Typically lasts hours, not a fixed expiry. Private files require a credentialed fetch. Google recommends considering a proxy because of browser cross-origin restrictions. |
| `imageMediaMetadata`, `videoMediaMetadata` | May provide dimensions and, for video, duration in milliseconds. Video metadata can lag upload. |
| `webViewLink` | Opens a Google viewer or editor in a browser; not a raw media URL. |

**Portal implication:** Resolve stale links again from file metadata. Offer a generic preview when absent. Neither [thumbnail guidance][thumb] nor the [field descriptions][files] promise coverage or generation time for every audio, video or PDF type.

## Durability and recovery

**Media:** Treat immutability as a Portal rule. [Drive content restrictions][content-restrictions] are mutable, not write-once retention. Prefer creating a new file over overwriting protected bytes, record its ID and verify size and a checksum on retrieval. Compare against a trusted record made at ingestion, not just current metadata. Drive exposes `size` and, when available for stored content, `sha256Checksum`. For ambiguous create outcomes, [pre-generated IDs][thumb] allow a retry with the same ID; a successful earlier create yields a conflict rather than a duplicate. [File fields][files]

**Archives:** An archive generated by Portal is technically another upload, not a Workspace document export. If its purpose is periodic recovery, treat it as backup regardless of filename. The [terms][terms] give no general export exception or clear boundary for a one-off portability export. Without prior written consent for backup, choose another backup destination. Even with consent, assess these shared risks:

- **Access loss:** One revoked grant can interrupt both media reads and archive restores. Test reauthorization separately from restoring data. A new token cannot recreate permanently deleted bytes; for that failure, test a restore from a copy independent of the Drive account. [Deletion][del] [OAuth expiration][oauth] · [Per-file scope][api-specific-auth]
- **Capacity:** Both workloads compete for the same user's upload allowance and available storage. Pooled storage may report organization-wide usage. Watch `storageQuotaExceeded` and the 500,000 direct-child folder limit; leave headroom for the next complete archive. [Quotas][quotas] · [Storage fields][about] · [Errors][handle-errors]
- **Deletion and retention:** Trash is automatically cleared after 30 days and permanent deletion can bypass trash. Non-head binary revisions not marked `keepForever` typically last 30 days but may disappear sooner after 100 unpinned revisions and another upload. Only 200 revisions per file can be pinned. Do not rely on revision history or trash as an independent backup. [Deletion][del] · [Revisions][manage-revisions]

[quotas]: https://developers.google.com/workspace/drive/api/guides/quotas
[api-specific-auth]: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
[manage-uploads]: https://developers.google.com/workspace/drive/api/guides/manage-uploads
[manage-downloads]: https://developers.google.com/workspace/drive/api/guides/manage-downloads
[handle-errors]: https://developers.google.com/workspace/drive/api/guides/handle-errors
[manage-revisions]: https://developers.google.com/workspace/drive/api/guides/manage-revisions
[content-restrictions]: https://developers.google.com/workspace/drive/api/guides/content-restrictions
[files]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files
[files/create]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create
[about]: https://developers.google.com/workspace/drive/api/reference/rest/v3/about
[oauth]: https://developers.google.com/identity/protocols/oauth2
[web]: https://developers.google.com/identity/protocols/oauth2/web-server
[prod]: https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
[release]: https://developers.google.com/workspace/drive/release-notes
[del]: https://developers.google.com/workspace/drive/api/guides/delete
[thumb]: https://developers.google.com/workspace/drive/api/guides/create-file
[get]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
[perf]: https://developers.google.com/workspace/drive/api/guides/performance
[terms]: https://developers.google.com/workspace/drive/api/terms
