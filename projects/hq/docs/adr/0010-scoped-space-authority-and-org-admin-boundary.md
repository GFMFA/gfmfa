# Scoped Space authority and non-snooping Org Admin boundary

Granting **Org Admins** unrestricted read access to every private **Space**—or piling on separate owner and department-lead hierarchies—creates governance bloat and breaks intuitive trust boundaries. The **Organization** separates authority into three natural scopes: **Org Admins** govern admission, deactivation, **Org Admin** appointment (with at least one active **Org Admin** always remaining), and orphaned private **Spaces** without reading unjoined private **Spaces**; **Space Managers** (held by the creator by default and transferable) manage a single **Space**'s metadata, archival, and private membership; and **Members** collaborate as peers with ownership of their own authored content.

## Considered Options

- **Four-tier hierarchy (Owner, Admin, Space Maintainer, Member).** Separating a distinct `Owner` tier above **Org Admin** mirrors multi-tenant SaaS billing software rather than a self-hosted **Organization** whose infrastructure already provides ultimate recovery.
- **Omnipotent Org Admin with silent read access to all private Spaces.** Violates the intuitive "closed room" expectation of a private **Space** and undermines trust in sensitive internal discussions.
- **Flat rooms with zero Space-level stewardship.** Allowing any newly added **Member** of a private **Space** to remove its creator or archive the **Space** creates avoidable surprises.

## Consequences

- **Org Admins** cannot silently inspect private **Spaces** they do not belong to; intervention is strictly bounded to orphaned private **Spaces** with zero active **Members** remaining.
- **Space Manager** authority never escalates into **Organization**-wide governance.
- Everyday collaboration in **Commons**, open **Spaces**, and joined private **Spaces** remains peer-driven without department-lead bureaucracy.
