# HQ

The private collaboration home for an **Organization**, independent of external developer platforms.

## Language

### Organization and membership

**Organization**:
The private internal collaboration home for **Members** and **Spaces**.
_Avoid_: Workspace, hub, site, mirror, portal

**Member**:
An internal person admitted to the **Organization** with a persistent identity that survives profile, contact, and deactivation lifecycle changes while retaining historical authorship attribution.
_Avoid_: User, account, guest, subscriber, tombstone

### Spaces

**Space**:
The **Organization**'s unit of collaboration and access, open to all active **Members** or private and hidden from non-members. Following a non-**Commons** open **Space** concerns personal attention, not access.
_Avoid_: Group, team, department, squad, channel

**Commons**:
The single permanent default open **Space** to which every active **Member** automatically belongs and which cannot be left, archived, or disposed of.
_Avoid_: HQ, general channel, home space, main lobby

### Collaboration

**Post**:
An asynchronous collaboration unit belonging to one **Space**, composed of a chronological sequence of **Entries**.
_Avoid_: Discussion, topic, thread, issue, contribution, root thread

**Entry**:
The opening contribution or a subsequent reply inside a **Post**, authored by one **Member** and composed of ordered **Blocks**, with a reply optionally targeting one earlier **Entry** directly in the same **Post**.
_Avoid_: Comment, floor, message, sub-thread, reply record

**Block**:
A self-contained, independent unit of content or interaction composed in sequence inside an **Entry**.
_Avoid_: Module, widget, plugin, card, record, component

### Drive

**Drive**:
The **Space**-scoped hierarchical store of **Folders** and **Files** that inherits its owning **Space**'s visibility, archival freeze, and stewardship.
_Avoid_: Cloud Drive, Library, repository, bucket, blob store

**Folder**:
A container for **Files** and nested **Folders** within a **Drive**.
_Avoid_: Directory, collection, album, shoot

**File**:
A stored logical artifact inside a **Drive** with a stable identity across renames and intra-**Space** moves, independent of **Post** lifecycles.
_Avoid_: Asset, blob, library entry, attachment

### Authority

**Org Admin**:
A **Member** with **Organization**-wide authority over membership, **Org Admin** appointment, **Commons** and managerless open **Space** stewardship, and blind disposal of orphaned private **Spaces**. This authority never grants read access to unjoined private **Spaces**.
_Avoid_: Owner, admin, workspace admin, superuser, moderator

**Space Manager**:
A **Member** with stewardship authority scoped strictly to one **Space**, covering its metadata, archival, content governance, and private **Space** membership without rewriting another **Member**'s authored **Blocks**. This authority leaves **Organization**-wide authority unchanged.
_Avoid_: Space Admin, Space Owner, Group Lead, team maintainer, channel admin, moderator
