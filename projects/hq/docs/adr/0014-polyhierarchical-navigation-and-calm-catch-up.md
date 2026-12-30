# Polyhierarchical navigation, calm catch-up, and read-path disclosure

Mixing storage ownership trees with **Member** navigation turns the home screen into an intrusive inbox, hides open **Spaces** from discovery, or couples routine reading to directory and administration payloads. HQ keeps one single-owner **Space** hierarchy with **Commons** as the pinned default home view, centers daily navigation on active subscribed or admitted **Spaces**, isolates cross-**Space** catch-up into a quiet on-demand utility, and decouples read paths from administration and authoring data.

## Considered Options

- **Cross-Space catch-up feed as the default home page.** Surfaces unread activity immediately, but creates inbox anxiety and pushes **Spaces** behind a stream.
- **Strict Space-only entry without cross-Space catch-up.** Removes noise, but forces active **Members** to poll every **Space** to notice mentions or replies.
- **Opt-out subscriptions that auto-follow every new open Space.** Scales poorly as **Spaces** multiply and forces manual muting.
- **Include Drive uploads in the global attention stream.** Turns iterative file curation into recurring noise without collaboration context.
- **Lock layout chrome, icons, and badge styling in architecture.** Couples durable information-architecture boundaries to reversible UI choices.

## Consequences

- Attention separates into two calm classes: direct mentions or direct replies, and ambient unread **Posts** inside subscribed active **Spaces**. **Commons** and admitted private **Spaces** stay subscribed, other open **Spaces** are opt-in, and **Drive** activity stays silent unless shared in a **Post**.
- Read progress stays private per **Member** with zero read receipts, and unread baselines anchor at each **Member**'s current eligibility point so historical **Posts** stay readable without retroactive unread floods.
- Deactivation clears non-**Commons** open-**Space** follows, and live read-time checks clear stale cues immediately upon access revocation, archival, Trash, or purge.
- Initial shell and read views load only session state, visible **Space** summaries, and target content, keeping the **Members** directory and governance flows outside everyday reading.
