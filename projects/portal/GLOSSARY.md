# Portal

**Portal** lets **Members** collaborate on GitHub work records and organize shared files under one workspace identity, whether or not they have GitHub accounts.

## Language

### Identity and organization

**Portal**:
The organization's private workspace for discussions, issues, project boards, the **Library** and the **Member** directory.
_Avoid_: Hub, site, mirror

**Member**:
A person admitted to **Portal** with a verified email address, a real name and a nickname. The person's identity survives changes to their profile or **External Identity**.
_Avoid_: User, account, subscriber

**Portal Role**:
A **Member**'s workspace-wide authority in **Portal**, either administrator or ordinary member. It is independent of GitHub permissions and **Group** leadership.
_Avoid_: Organization role, permission tier, access level

**Group**:
A named unit of **Portal** membership that can own **Folders**. A **Member** can belong to any number of **Groups**.
_Avoid_: Team, department, squad, user group, circle

**Group Lead**:
A **Member** with authority over ordinary membership in one **Group**, subfolders under its **Folders**, and **Library Entries** in them. This authority belongs to that membership and leaves the **Portal Role** unchanged.
_Avoid_: Team maintainer, group admin, moderator

**Invite**:
A revocable invitation to become a **Member** after email verification. A shared link can admit several people, while an email invitation is reserved for one recipient.
_Avoid_: Registration code, signup link, allowlist entry

**External Identity**:
A GitHub account that a **Member** has linked to **Portal** for sign-in and claiming **Contributions** authored directly on GitHub. Workspace authority and notification settings stay with the **Member**.
_Avoid_: Social login, linked profile, write credential

**Tombstone**:
The retained identity of a deactivated **Member**. Historical authorship and upload attribution remain intact after access and notifications end.
_Avoid_: Deleted user, archived account

### Collaboration

**Contribution**:
A GitHub discussion, issue or comment published through **Portal** or authored directly on GitHub.
_Avoid_: Post, entry, item

**Assignment**:
A **Portal**-owned responsibility record linking an issue to one or more active **Members**. It stays independent of native GitHub assignees and leaves upstream content untouched.
_Avoid_: Local assignment, proxy assignment, GitHub assignee

**Node Sidecar**:
The supplementary **Portal** record for one **Contribution**. It is the authority for **Portal**-originated authorship and **Assignments** on that **Contribution**.
_Avoid_: Shadow record, local copy, metadata header

**Root Thread**:
A discussion or issue together with all its comments and replies. It is the unit of unread notification state for each **Member**.
_Avoid_: Conversation, notification group

### Files

**Asset**:
An immutable file managed by **Portal** with a permanent identity independent of any **Folder** or product use. One **Asset** can appear across the **Library**, **Contributions** and **Member** avatars without duplicating its content.
_Avoid_: Attachment, upload, blob, drive file

**Library**:
The shared file workspace in **Portal** where **Members** organize, browse and archive **Assets** in **Folders**.
_Avoid_: Drive, bucket, file server, attachment store

**Folder**:
A named container in the **Library** hierarchy that can belong to a **Group**. The top level of the **Library** is itself a **Folder**.
_Avoid_: Directory, bucket, partition

**Library Entry**:
A cataloged placement of one **Asset** inside a **Folder**, with its own display name and trash state. Removing or purging a **Library Entry** leaves the underlying **Asset** intact for all other uses.
_Avoid_: File copy, folder item, drive shortcut

**External Attachment**:
A private file hosted by GitHub inside a **Contribution** authored on GitHub. **Portal** serves it read-only to **Members** as an upstream file rather than an **Asset**.
_Avoid_: Asset, mirrored file, synced upload
