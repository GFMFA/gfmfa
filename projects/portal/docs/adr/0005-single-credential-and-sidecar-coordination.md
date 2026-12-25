# Single GitHub write credential and Sidecar coordination

Portal sends every GitHub write through the GitHub App installation token without injecting Portal identity or Assignment metadata headers into Member Markdown, and stores Portal authorship, Assignments, mentions, and notification state in D1. External Identities stay read-only mappings used for GitHub sign-in, claiming native GitHub Contributions, resolving native `@login` mentions, and optional avatar sync.

## Considered Options

- **Dual-mode direct and proxied writes with embedded Markdown headers (superseded ADR-0002).** Storing encrypted user OAuth tokens, probing repository push permissions before each write, and injecting `portal:meta` comments split capabilities across Members, required body-revision locking on assignment changes, and polluted upstream Markdown.
- **Mirror Portal Assignments onto native GitHub assignees.** Members without GitHub accounts or repository access cannot hold native GitHub assignees, which breaks uniform issue responsibility across the organization.

## Consequences

- Portal never stores user-to-server GitHub tokens or probes per-user repository permissions.
- Portal serializes prose mentions to non-pinging fullwidth text (`＠Name`) on GitHub while keeping Member Markdown otherwise intact, and delivers coalesced email notifications from one explicit toggle defaulting to enabled.
- Editing rights on Portal-published Contributions depend on the Node Sidecar or a bound External Identity rather than Markdown headers.
