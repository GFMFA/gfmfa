# Single GitHub write credential and Sidecar coordination

Portal sends every GitHub write through the GitHub App installation token without adding Portal identity or Assignment headers to Member Markdown. Portal authorship, Assignments, mentions, and notification state live in D1. External Identities stay read-only mappings used for GitHub sign-in, claiming native GitHub Contributions, resolving native `@login` mentions, and optional avatar sync.

## Considered Options

- **Dual-mode direct and proxied writes with embedded Markdown headers**, superseded from ADR-0002. Storing encrypted Member OAuth tokens, probing repository push permissions before each write, and injecting `portal:meta` comments split capabilities across Members. That design also required body-revision locking on Assignment changes and polluted upstream Markdown.
- **Mirror Portal Assignments onto native GitHub assignees.** Members without GitHub accounts or repository access cannot hold native GitHub assignees, which breaks uniform issue responsibility across the organization.

## Consequences

- Portal never stores user-to-server GitHub tokens or probes per-Member repository permissions.
- Portal serializes prose mentions to non-pinging fullwidth `＠Name` text on GitHub while keeping the rest of Member Markdown intact. Coalesced email notifications run from one explicit toggle that defaults to enabled.
- Editing rights on Portal-published Contributions depend on the Node Sidecar or a bound External Identity rather than Markdown headers.
