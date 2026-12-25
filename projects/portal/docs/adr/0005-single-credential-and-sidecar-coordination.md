# Single GitHub write credential and Sidecar coordination

Members participate in Portal whether or not they have GitHub accounts, and upstream GitHub threads should stay clean for native GitHub readers. Portal sends every GitHub write through the GitHub App installation token without embedding Portal headers in Markdown, keeping Portal authorship, Assignments, mentions, and notification state in D1 while External Identities remain read-only mappings.

## Considered Options

- **Dual-mode direct and proxied writes with embedded Markdown headers.** Our earlier Portal design stored encrypted Member OAuth tokens, probed repository push permissions before each write, and injected metadata comments into Markdown. We dropped it because it split capabilities across Members, required body-revision locking on Assignment changes, and polluted upstream Markdown.
- **Mirror Portal Assignments onto native GitHub assignees.** Members without GitHub accounts or repository access cannot hold native GitHub assignees, which breaks uniform issue responsibility across the organization.

## Consequences

- Portal never stores user-to-server GitHub tokens or probes per-Member repository permissions.
- Portal serializes prose mentions to non-pinging fullwidth text on GitHub while keeping the rest of Member Markdown intact.
- Editing rights on Portal-published Contributions depend on the Node Sidecar or a bound External Identity rather than embedded Markdown headers.
