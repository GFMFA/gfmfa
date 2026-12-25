# Single GitHub write credential and Sidecar coordination

Portal sends every GitHub write through the GitHub App installation token with unmodified Member Markdown, and stores Portal authorship, Assignments, mentions, and notification state in D1. External Identities remain read-only mappings used only for GitHub sign-in, claiming native GitHub Contributions, resolving native `@login` mentions, and optional avatar sync.

## Considered Options

- **Dual-mode direct and proxied writes with embedded Markdown headers (superseded ADR-0002).** Storing encrypted user OAuth tokens, probing repository push permissions before each write, and injecting `portal:meta` comments split capabilities across Members, forced six-step optimistic locking on assignment changes, and polluted upstream Markdown.
- **Mirror Portal Assignments onto native GitHub assignees.** Members without GitHub accounts or repository access cannot hold native GitHub assignees, which breaks uniform issue responsibility across the organization.

## Consequences

- Portal never stores user-to-server GitHub tokens or probes per-user repository permissions.
- Every Portal-authored mention publishes as non-pinging fullwidth text (`＠Name`) while Portal delivers coalesced email notifications from one explicit opt-out toggle defaulting to enabled.
- Editing rights on Portal-published Contributions depend on the Node Sidecar or a bound External Identity rather than Markdown headers.
