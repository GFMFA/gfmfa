# Media renditions, resumable transfer, and untrusted File isolation

**A preview needs the same access check as the original.** A [File belongs to one Space][files], even when a Topic references it. For a [Restricted Space][membership], check active membership in the Organization and admission to that Space before returning a name, thumbnail, cached response or byte range. An Org Admin outside the Space and a Former Member must learn no more than they would from an unknown File ID.

**The transfer choice is where progress survives a disconnect.** [Drive][resume] can hold an acknowledged byte offset while a Worker checks each chunk. [R2 multipart][parts] can hold independent parts until the phone finishes, at the cost of a second transfer to Drive. Neither requires a Worker to hold the entire File in memory.

Sources checked 2026-12-26 UTC. This compares designs for Workers Paid and Google Drive API v3. The flows and tests are proposals, not a deployment or an architecture decision.

## Where to generate a rendition

[`drive.file`][scope] covers files the app creates or receives access to individually. It does not confer Space membership. A Worker acting through one Google identity can fetch private bytes for admitted Members. Keep its credentials server-side and resolve the Drive ID from the authorized File, never from an arbitrary source URL. With separate Google grants, verify that the serving identity can read the result; the creator's grant does not establish that. For example, a Google user with read access can select the File through Google Picker under the serving grant. A [service account][shared] cannot own files or supply storage. It needs a shared drive with pooled storage and [shared drive support][support], or OAuth on behalf of a human.

| Path | What it buys | Boundary and fallback |
| --- | --- | --- |
| [Drive thumbnail][fields] | No separate image pipeline. Fetch the private `thumbnailLink` with credentials behind the Worker. | `hasThumbnail` does not prove access. Links typically last hours. Refresh metadata on expiry; show a generic icon if unavailable. |
| [Cloudflare Images binding][images] | Feed the authorized byte stream to the Worker binding, without a public URL. Generate fixed sizes on demand or store a validated result in private R2. | No automatic result cache. [Binding input stops at 20 MB][formats], even though remote transformations list 100 MB. Reject unsupported inputs; SVG is not resized and animations above 50 MP can pass through untransformed. |
| [URL transformation through Worker fetch][fetch] | `cf.image` lets a Worker constrain parameters and reuse cached variants of a source URL. | [Authenticated origin mode][origin] explicitly opts into public caching with `share-publicly`. A [transformation URL][url] can return a cached result without consulting the source. Exclude paths that allow direct retrieval outside the membership check. |

[Images pricing][prices] counts each source and parameter combination once per calendar month, excluding format and quality. Two widths for 3,000 distinct originals mean 6,000 transformations. Workers Paid does not upgrade the default Images Free plan. Images Free returns error `9422` for new transformations beyond 5,000; Images Paid includes 5,000 then charges $0.50 per 1,000. That example adds $0.50 in transformation usage on Paid. Never redirect to an unverified original on failure.

**Video posters and clips.** The [Media Transformations binding][media-binding] can take a private stream and emit a still, an MP4 clip or extracted audio. Plan for [inputs under 100 MB and at most ten minutes][media-limits], preferably H.264 MP4 with AAC or MP3 audio. The documented video and audio output duration is 1–60 seconds. For longer playback, compare range reads of compatible originals with download-only access; a successful poster says nothing about playback on a phone. [Drive terms][drive-terms] require Google's express prior written consent for broad video distribution or using Drive in place of a large-scale CDN.

**Video costs differ from image costs.** [URL transformations][media-price] share the image allowance: one operation per still or per output second of video or audio, deduplicated monthly. The binding is unbilled in public beta, with possible extra latency. Cloudflare says it will count every binding operation individually after beta. A stored poster avoids repeated processing in exchange for storage and deletion work.

## What survives a mobile disconnect?

[Workers Paid Standard][workers] starts at $5/month for 10 million requests and 30 million CPU ms. Additional usage costs $0.30 per million requests and $0.02 per million CPU ms. [Inbound limits][limits] follow the zone plan (100 MB on Free or Pro) **per request**. Stream chunks: 128 MB is shared by an isolate, HTTP CPU defaults to 30 seconds and can rise to five minutes. Network waits are not CPU, but a disconnect can cancel work; `waitUntil()` grants at most 30 extra seconds.

**A shared Google identity concentrates usage.** [Drive limits][quota] allow a 5 TB File, but a Google Workspace identity has a 750 GB daily upload and copy limit across My Drive and shared drives. Only the first File crossing the limit can finish. Plan for a 24-hour pause before further uploads or copies. Staging can absorb a pause, not raise that limit.

### Relay chunks through a Worker

1. **Start.** Bind an opaque transfer ID to the Member, Space, expected size and target File. Initiate [Drive resumable creation][resume] with `uploadType=resumable` and keep the returned `Location` server-side. Serialize writes per transfer. Recheck access on status, each chunk and publication.
2. **Send.** Use sequential `PUT` requests with `Content-Range` and the chunk's `Content-Length`. Use multiples of 256 KiB except for the last chunk. For example, 8 MiB means 128 data requests per GiB before retries. Smaller chunks cost more requests but bound the data at risk per attempt. [Workers sets length from the body][length]; use a known-length body or `FixedLengthStream`, not a manually set header.
3. **Recover.** After a lost response, make an empty [status PUT][resume] with `Content-Range: bytes */N` for total size N. On `308`, resume one byte after the inclusive `Range` end, or at zero if absent. On `200` or `201`, verify completion. Plan for one-week expiry; on session `404`, reconcile the destination before restarting. A [pre-generated Drive ID][ids] lets a repeated successful create return `409` instead of making a duplicate. Verify the existing bytes before accepting that conflict. For [rate limits][quota], back off with jitter rather than looping on new sessions.
4. **Publish once.** Compare [size and SHA-256 when present][fields] with the expected content, validate the File and commit its Space reference only if still authorized. Keep incomplete or rejected bytes inaccessible and schedule cleanup. Persist progress server-side: [browser storage can be evicted][storage]. If the phone loses the source, require reselection and verify it matches before appending.

**Direct phone to Drive** removes the Worker data hop if the phone holds an appropriate [Google grant][scope]. It moves chunk control outside the Worker and requires a separate check of durable read access and publication rights. The [Drive protocol][resume] is not proof that handing a server-created session URI to a browser works without credentials. Treat the URI as a secret, omit it from logs and verify browser and grant behavior before relying on that handoff; never give the phone a shared Google token.

### Stage independent parts in R2

A single [presigned PUT][signed] authorizes a whole write, not a resume offset. For retry by part, let a Worker authorize each [multipart write][parts], retain the transfer ID, part numbers and [returned ETags][objects], and complete only a verified set. Use equal parts of at least 5 MiB except the last, at most 10,000 parts. Respect [R2's exact ceilings][r2-limits] of 5 GiB minus 5 MiB per part and 5 TiB minus 5 GiB per object, plus the lower Worker ingress limit. Incomplete transfers abort after seven days by default.

**Direct staging variant.** Instead of relaying parts, test short-lived [presigned PUTs][signed] for individual [S3 UploadPart operations][s3]. This removes the Worker data hop but permits replay: writing the same part number replaces it. Verify signature coverage of the upload ID and part number, [browser access to ETag][bucket], and the stored parts against server expectations before completion. Reject unexpected sizes and check the finished bytes before publication.

With either staging path, the phone need not stay connected while Drive catches up. Pin the completed object to a unique key and ETag. Read [conditional byte ranges][objects] into the same Drive recovery flow, checkpoint between requests, then delete the staging object. Clean up abandoned completed objects separately. [R2 requires a subscription][signup]. [R2 Standard][r2] includes 10 GB-month, 1 million Class A operations (including part writes) and 10 million Class B operations (including reads) monthly. Egress is free; retries, extra reads and retention consume those allowances.

### Resume a download or seek

Check [`canDownload`][download] and forward a single byte range to `files.get?alt=media` or use `revisions.get` for a binary revision marked “Keep Forever”. Bind local progress to an exact representation, not just the File name. Under [RFC 9110 §§13–15][range], append only a matching `206` interval after checking `Content-Range` and version. A full `200` replaces the partial copy; on `416`, reconcile length and version. Never splice two revisions. Ten upstream media GETs at [200 quota units each][quota] would consume 2,000 units before retries. At the published 325,000 units per minute per Google user per project, that allows at most 1,625 such GETs per minute if nothing else consumes quota. Check the actual project limits and measure requests per seek.

## How to isolate untrusted bytes

**Separate admission from rendering.** [OWASP][owasp] recommends limiting size and extensions, checking signatures alongside content validation, generating storage names and scanning or sandboxing where available. A supplied MIME type is not proof. Keep originals quarantined during checks. For inline images, decode and re-encode to an allowed raster type with resource limits and strip unnecessary metadata. Rewriting is not a safety guarantee.

- **Download only.** For HTML, SVG, archives, documents and unknown types, propose a separate download host with `Content-Type: application/octet-stream`, [`Content-Disposition: attachment`][disposition] and [`X-Content-Type-Options: nosniff`][sniff]. Use a generated safe filename without paths or controls. Disposition asks the browser to save; it cannot protect someone opening the saved File.
- **Inline preview.** Serve only validated outputs with the exact media type and `nosniff`. A [different origin][sop] separates browser authority; a different path does not. Keep the application cookie host-only using [`__Host-`][cookie]. For any response interpreted as a document, [CSP `sandbox`][sandbox] without exceptions disables scripts and gives it an opaque origin. Add [`frame-ancestors 'none'`][frames] where framing is unnecessary.
- **Authenticate the separate host.** One design exchanges a single-use code for a host-only media session bound to the Member and File. Recheck current admission on every request, including HEAD and retries. Restrict [CORS][cors] to necessary origins; browser read policy does not prevent [embedding][sop]. A direct [R2 presigned GET][signed] skips this check: anyone holding it can reuse it for its lifetime (one second to seven days). Expiry alone cannot enforce immediate removal. No check recalls bytes already delivered.
- **Cache bytes, not permission.** Return [`Cache-Control: private, no-store`][store] to the browser. Optionally store a separate internal response keyed by Space, File, revision, rendition and output type behind the check. [Cache API][cache] writes and deletes are local to a data center. It rejects `put` of a `206`, but can answer ranges from a complete response with `Content-Length` within the [512 MB object limit][limits]. Purging is not revocation.

## What to measure before choosing

- **Cost and latency:** Compare Drive thumbnails, cold and warm binding calls and stored renditions across regions. Record preview coverage, median and p95 first byte and seek time, CPU ms, transformation counts, Drive quota usage, R2 operations and retained bytes.
- **Recovery:** Compare 1 and 8 MiB Drive chunks with 8 MiB R2 parts on target phones. Switch networks, suspend the app, lose the final response and expire the session. Count retransmitted bytes, time to resume and orphaned objects. Require one complete File with matching bytes or no publication.
- **Isolation:** Warm two locations, remove admission and retry a preview, HEAD, range and transfer completion. Compare denials with unknown IDs. Test copied URLs, misleading types and direct navigation to HTML and SVG. Require no new disclosure, script execution or application cookie on the media host.

[membership]: https://github.com/GFMFA/gfmfa/issues/74#issuecomment-8096502195
[files]: https://github.com/GFMFA/gfmfa/issues/75#issuecomment-8097902788
[limits]: https://developers.cloudflare.com/workers/platform/limits/
[workers]: https://developers.cloudflare.com/workers/platform/pricing/
[cache]: https://developers.cloudflare.com/workers/runtime-apis/cache/
[prices]: https://developers.cloudflare.com/images/pricing/
[images]: https://developers.cloudflare.com/images/optimization/binding/
[formats]: https://developers.cloudflare.com/images/get-started/limits/
[origin]: https://developers.cloudflare.com/images/optimization/transformations/control-origin-access/
[signed]: https://developers.cloudflare.com/r2/api/s3/presigned-urls/
[parts]: https://developers.cloudflare.com/r2/objects/multipart-objects/
[r2]: https://developers.cloudflare.com/r2/pricing/
[objects]: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
[scope]: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
[resume]: https://developers.google.com/workspace/drive/api/guides/manage-uploads
[download]: https://developers.google.com/workspace/drive/api/guides/manage-downloads
[fields]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files
[quota]: https://developers.google.com/workspace/drive/api/guides/quotas
[drive-terms]: https://developers.google.com/workspace/drive/api/terms
[ids]: https://developers.google.com/workspace/drive/api/guides/create-file
[owasp]: https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html
[sop]: https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy
[sniff]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Content-Type-Options
[sandbox]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox
[cookie]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
[store]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control
[range]: https://www.rfc-editor.org/rfc/rfc9110.txt
[disposition]: https://www.rfc-editor.org/rfc/rfc6266.txt
[length]: https://developers.cloudflare.com/workers/runtime-apis/request/
[media-binding]: https://developers.cloudflare.com/stream/transform-videos/bindings/
[media-limits]: https://developers.cloudflare.com/stream/transform-videos/
[media-price]: https://developers.cloudflare.com/stream/pricing/
[storage]: https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
[frames]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors
[cors]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS
[url]: https://developers.cloudflare.com/images/optimization/transformations/url/
[fetch]: https://developers.cloudflare.com/images/optimization/transformations/transform-via-workers/
[signup]: https://developers.cloudflare.com/r2/get-started/
[shared]: https://developers.google.com/workspace/drive/api/guides/about-shareddrives
[s3]: https://developers.cloudflare.com/r2/api/s3/api/
[bucket]: https://developers.cloudflare.com/r2/buckets/cors/
[support]: https://developers.google.com/workspace/drive/api/guides/enable-shareddrives
[r2-limits]: https://developers.cloudflare.com/r2/platform/limits/
