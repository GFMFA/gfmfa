# Separate Portal authority from GitHub authorship

GitHub owns collaboration content, but one GitHub App can publish for many Members. Portal matches authors to bound External Identities first and uses the Node Sidecar for Proxied Authorship so linking an account brings earlier GitHub contributions into the same Member history. Portal checks the acting Member’s authority before routing a write because the App may have broader permissions than the Member.

## Considered Options

- **Require GitHub write access** — Members without GitHub accounts would lose the ability to contribute.
- **Trust the attribution header** — An upstream editor could copy the header to claim another Member’s work or remove it to revoke editing rights.

## Consequences

A Local Assignment can add a header to an issue with Direct Authorship. The presence of a header alone cannot establish Proxied Authorship.
