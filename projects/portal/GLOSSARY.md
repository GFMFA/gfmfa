# Portal

Internal collaboration workspace that presents an organization's upstream discussions, issues, and project boards alongside unified **Member** identity, **Group** directory, and managed **Asset** storage.

## Language

### Identity and Organization

**Portal**:
The focused internal workspace where each **Member** collaborates on discussions, issues, project boards, shared **Folder** hierarchies, and the **Member** directory without repository-oriented developer chrome.
_Avoid_: Hub, site, mirror

**Member**:
A person admitted to the **Portal** with an immutable identity, a real name, a nickname, a sign-in email address, and optional additional contact fields.
_Avoid_: User, account, subscriber

**Portal Role**:
A **Member**'s workspace-wide authority level within the **Portal**, either `admin` or `member`, independent of any upstream organization role.
_Avoid_: Organization role, permission tier, access level

**Group**:
A named functional unit within the **Portal** to which a **Member** can belong, optionally linked to an upstream organization team.
_Avoid_: Team, department, squad, user group, circle

**Group Lead**:
A **Member** of a **Group** authorized to manage membership in that **Group** and every **Folder** owned by it.
_Avoid_: Team maintainer, group admin, moderator

**Invite**:
A revocable shared link or single-recipient email invitation that authorizes activating a **Member** profile after email verification.
_Avoid_: Registration code, signup link, allowlist entry

**External Identity**:
An optional upstream account bound to a **Member** for sign-in and **Direct Authorship**.
_Avoid_: Social login, linked profile

**Tombstone**:
The deactivated state of a former **Member** whose access and notifications are revoked while preserving all historical authorship and audit references.
_Avoid_: Deleted user, archived account

### Collaboration

**Direct Authorship**:
Upstream content creation recorded directly under a **Member**'s bound **External Identity** when that identity holds write access to the upstream repository.
_Avoid_: Native post, personal write

**Proxied Authorship**:
Upstream content creation recorded by the **Portal** on behalf of a **Member** without upstream write access, attributed back to that **Member** through a **Node Sidecar**.
_Avoid_: Bot post, ghost write, anonymous proxy

**Node Sidecar**:
Supplementary **Portal** record associated with an upstream discussion, issue, or comment, holding **Proxied Authorship**, local assignments, each **Asset Reference**, and unread notification state.
_Avoid_: Shadow record, local copy

### Files

**Asset**:
A managed binary file behind the **Portal** with a permanent identifier, whether placed in a **Folder** or referenced inline within a discussion, issue, or comment.
_Avoid_: Attachment, upload, blob, drive file

**Folder**:
A named container in the **Portal**'s shared file hierarchy, optionally owned by a **Group**, in which an **Asset** can be placed for browsing and organization.
_Avoid_: Directory, bucket, partition

**Asset Reference**:
A live link from an upstream discussion, issue, or comment to an **Asset**, acting alongside **Folder** placement and active **Member** avatar assignment as a reachability root that keeps the **Asset** alive.
_Avoid_: Attachment binding, file association

**Orphan Asset**:
An **Asset** that is not placed in a **Folder**, not held by any live **Asset Reference**, and not assigned as an active **Member** avatar, making it eligible for automatic trashing once its grace period expires.
_Avoid_: Dangling upload, dead attachment
