# Organization-native passwordless authentication

Once detached from GitHub as its collaboration backend, tying sign-in to third-party identity providers forces account dependencies onto non-technical **Members** and adds external identity-linking complexity. The **Organization** anchors every **Member** to a persistent internal identity backed by a verified email address and authenticates sign-in natively through email one-time codes or sign-in links.

## Considered Options

- **Sign in with Google or GitHub OAuth.** Our earlier design linked GitHub accounts as `External Identities` for sign-in and upstream contribution attribution, and the **Organization** also uses Google Drive for storage. We dropped third-party IdP sign-in because not every teammate holds a GitHub or Google account, and detaching from GitHub removes the reason to link external developer identities.
- **Passkeys (WebAuthn) on Day 0.** Adds device registration, attestation, and account-recovery ceremony on Day 0 without being required for passwordless access.
- **Email and password.** Passwords add credential-management burden and reuse risk without improving accessibility over email verification.

## Consequences

- Every invited or bootstrap-authorized person with an email address can join and recover access to the **Organization** without creating a GitHub or Google account, while open self-signup remains blocked.
- Changing a **Member**'s email address leaves the underlying **Member** identity and historical attribution intact.
- The **Organization** no longer stores or reconciles third-party OAuth bindings (`External Identity`).
- Outbound sign-in verification and optional invitation email delivery depend only on standard email sending from Cloudflare Workers, remaining independent of the internal database or state primitive chosen later.
