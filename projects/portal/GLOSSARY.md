# Portal

**Portal** lets **Members** collaborate and share files whether or not they have GitHub accounts.

## Language

### Identity and organization

**Portal**:
The organization's private workspace for discussions, issues, project boards, shared files and the **Member** directory.
_Avoid_: Hub, site, mirror

**Member**:
A person admitted to **Portal** with a verified email address, a real name and a nickname. The person's identity survives changes to their profile or **External Identity**.
_Avoid_: User, account, subscriber

**Portal Role**:
A **Member**'s workspace-wide authority in **Portal**, either `admin` or `member`. It is independent of GitHub permissions and **Group** leadership.
_Avoid_: Organization role, permission tier, access level

**Group**:
A named unit of **Portal** membership that can own **Folders** and correspond to a GitHub team. A **Member** can belong to any number of **Groups**.
_Avoid_: Team, department, squad, user group, circle

**Group Lead**:
A **Member** with authority over ordinary membership in one **Group** and **Asset** placement in its **Folders**. This authority belongs to that membership and leaves the **Portal Role** unchanged.
_Avoid_: Team maintainer, group admin, moderator

**Invite**:
A revocable invitation to become a **Member** after email verification. A shared link can admit several people, while an email invitation is reserved for one recipient.
_Avoid_: Registration code, signup link, allowlist entry

**External Identity**:
A GitHub account that a **Member** has linked to **Portal** for sign-in and attribution. The link alone gives no repository permissions.
_Avoid_: Social login, linked profile

**Tombstone**:
The retained identity of a deactivated **Member**. Historical authorship and upload attribution remain intact after access and notifications end.
_Avoid_: Deleted user, archived account

### Collaboration

**Direct Authorship**:
Authorship under the **Member**'s own **External Identity** with write access to the GitHub repository.
_Avoid_: Native post, personal write

**Proxied Authorship**:
Authorship credited to a **Member** when **Portal** publishes on their behalf because they lack an **External Identity** with repository write access.
_Avoid_: Bot post, ghost write, anonymous proxy

**Local Assignment**:
An issue assignment recorded in **Portal** for a **Member** who had no **External Identity** with repository access at the time of assignment. It is independent of whether the issue has **Direct Authorship** or **Proxied Authorship**.
_Avoid_: Local ownership, proxy assignment

**Node Sidecar**:
The supplementary **Portal** record for one GitHub discussion, issue or comment. It is the authority for **Proxied Authorship** and **Local Assignment** on that contribution.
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
