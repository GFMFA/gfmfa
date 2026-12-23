# Separate Portal authority from GitHub authorship

GitHub owns collaboration content, but one GitHub App can publish for many Members. Portal resolves the author through the bound External Identity first and the Node Sidecar second so a Member can claim their own GitHub history without losing earlier Proxied Authorship. Portal checks the acting Member’s authority before routing a write because the App may have broader permissions than the Member.

## Considered Options

- **Require GitHub write access** — Members without GitHub accounts would lose the ability to contribute.
- **Trust the attribution header** — An upstream editor could copy the header to claim another Member’s work or remove it to revoke editing rights.

## Consequences

A Local Assignment can add a header to an issue with Direct Authorship. The presence of a header alone cannot establish Proxied Authorship.
