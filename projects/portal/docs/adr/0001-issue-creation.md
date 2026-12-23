# Issue creation across GitHub, D1 and Queues

## Decision

GitHub owns the Issue. Once GitHub returns its node ID and number, Portal returns that result to the Member even if D1 or Queue work remains. Portal uses the authenticated Member and the confirmed node to restore Proxied Authorship. The attribution header is editable upstream and cannot grant edit rights.

The [creation handler](../../src/issue-creation.ts) reserves a request ID for one Member and one input fingerprint before the mutation. The [Issue form](../../web/threads.tsx) reuses the ID when the Member submits unchanged input again. Portal retains identifiers and recovery metadata in D1. The title and body stay on GitHub.

## Considered Options

- **Retry the entire operation** — A failed Node Sidecar write or Queue send can follow a successful GitHub mutation. Repeating the mutation can create a second Issue.
- **Deduplicate by content** — Two independently submitted Issues can legitimately have the same title and body.
- **Rebuild permissions from Markdown** — An upstream editor could copy an attribution header and confer editing rights on another Member.

## Consequences

| Observed outcome | Portal behavior |
| --- | --- |
| D1 holds the Issue number and the same Member repeats the request ID with unchanged input | Portal returns the recorded Issue without calling GitHub again. |
| D1 holds a reservation without a node ID, or the same Member reuses the ID with different input | Portal returns HTTP 409. Check GitHub before starting a new submission. |
| The [GitHub gateway](../../src/github.ts) reports a definite mutation rejection | Portal releases the reservation for a retry. An interrupted response leaves the outcome unknown and the reservation in place. |
| GitHub confirms creation but the D1 receipt write fails | The Member receives the Issue number. Until the trusted Queue message restores the receipt, replay returns HTTP 409. |
| The initial Node Sidecar write fails | The [Queue consumer](../../src/refresh.ts) can repair the mapping from a trusted creation message or a stored receipt. Later edits and assignments take precedence over the original metadata. |
| Queue delivery fails after the receipt is stored | The [scheduled handler](../../src/reconcile.ts) retries pending deliveries. |
| Neither D1 nor Queue retains the confirmed mapping | Portal shows the Issue number and requests an admin check. Verify authorship and assignments independently before granting access. |

The browser generates a fresh ID when a Member opens a new form or changes the input between submissions. Portal assigns an independent ID to every request that omits one. A Worker interruption between the upstream commit and durable confirmation can require manual investigation. Use the [fault tests](../../test/issue-create.worker.test.ts) when changing the recovery boundary.
