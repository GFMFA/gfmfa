# Confirm external writes at the provider boundary

D1 cannot commit a transaction with GitHub, Google Drive or Email Sending. Portal releases a reservation when a write cannot have taken effect and keeps it when the outcome is unknown. Once the provider confirms the write, Portal reports success and repairs the remaining work instead of asking the Member to repeat it.

GitHub returns a node ID but cannot recover a Member's identity from a request ID. Portal keeps the confirmed mapping in D1 and sends it through a private queue, independently of the Node Sidecar. Drive accepts a private Portal ID before creation, so a saved intent and live metadata suffice for recovery. A failed email send releases the new Invite or sign-in challenge and cooldown because the recipient needs a working link or code to proceed.

## Considered Options

- **Issue-only confirmation** — The superseded design protected issue creation but left discussions and comments vulnerable to duplication and lost editing rights. A failed Local Assignment or label update could still hide a successful GitHub write.
- **Retry every interrupted write** — A lost response is indistinguishable from a lost request. Repeating a creation can publish a second Contribution or create a second Folder.

## Consequences

An unresolved reservation can require operator review. Even a confirmed Contribution needs independent verification if both receipt storage and queue dispatch fail. Editable Markdown cannot supply the missing [authority](0002-authorship.md). Repair messages can arrive out of order, so restoring an author must preserve a newer Local Assignment.

An interrupted Drive transition can temporarily hide an Asset and block changes. Recovery checks physical placement and trash state before resuming [lifetime decisions](0003-asset-lifetime.md). Email acceptance does not prove inbox delivery.
