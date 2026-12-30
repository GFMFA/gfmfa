# Link-first admission and real-name Member identity

Requiring **Org Admins** to collect personal emails before inviting teammates adds friction in a small internal **Organization**, while unique ASCII usernames cause signup collisions in a Simplified Chinese workflow. HQ uses revocable, copyable invitation links with single-use defaults and separates **Member** identity into an immutable internal ID, a required real name corrected only by **Org Admins**, an optional self-managed display name, and a private login email.

## Considered Options

- **Email-bound invitations only.** Prevents link forwarding, but forces **Org Admins** to collect email addresses out-of-band before sending invites.
- **Mandatory or optional unique `@username` handles.** Mirrors public networks, but forces non-technical teammates to invent handles when sign-in uses email verification and mentions bind to immutable internal IDs.
- **Hidden real names or self-editable real names.** Hiding real names breaks peer lookup and mention disambiguation, while self-editable real names turn accountability into a second nickname field.
- **In-place Org Admin login-email overwrite or Day-0 invite approval queues.** Replacing an active **Member**'s login email in place breaks non-snooping by granting access to unjoined private **Spaces**, while approval queues add unnecessary friction for a 10 to 100 **Member** team.
- **In-app audit viewers, outbound security-alert emails, or two-admin software recovery workflows.** Adds enterprise machinery unnecessary for a small internal **Organization** that communicates out-of-band.

## Consequences

- HQ accepts the Day-0 residual risk of shareable multi-use links without an approval queue, mitigating it through single-use defaults, redemption-roster inspection, instant revocation, and automatic revocation of an **Org Admin**'s unexpired links on demotion or deactivation.
- Every invitation admits a regular **Member** into **Commons** only, never pre-enrolling invitees into private **Spaces** or **Org Admin** roles.
- Permanent login-email loss requires out-of-band identity confirmation, deactivation, new-email verification, and reactivation of the original **Member** identity, which permanently resets prior private **Space** memberships, roles, and follows; a one-person private **Space** becomes orphaned and unrecoverable under total email and session loss. When the sole remaining active **Org Admin** loses login email access without first promoting a peer, the cloud infrastructure operator runs recovery under equivalent identity verification, preserving active **Org Admin** status while applying the same private-**Space** reset.
- **Organization**-level audit logs remain operator-only D1 metadata logs that persist during normal operations and recover up to the selected valid recovery point on restore. Outbound email covers only sign-in verification and invitations.
