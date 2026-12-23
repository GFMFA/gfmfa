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
A **Member** with authority over ordinary membership in one **Group** and the **Assets** in its **Folders**. This authority belongs to that membership and leaves the **Portal Role** unchanged.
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
Authorship credited to a **Member** in **Portal** when **Portal** publishes on that person's behalf through its GitHub App.
_Avoid_: Bot post, ghost write, anonymous proxy

**Local Assignment**:
Responsibility for a GitHub issue assigned in **Portal** to a **Member** who lacks access to the repository. It is independent of whether the issue has **Direct Authorship** or **Proxied Authorship**.
_Avoid_: Local ownership, proxy assignment

**Node Sidecar**:
The supplementary **Portal** record for one GitHub discussion, issue or comment. It is the authority for **Proxied Authorship** and **Local Assignment** on that contribution.
_Avoid_: Shadow record, local copy

**Root Thread**:
A discussion or issue together with all its comments and replies. It is the unit of unread notification state for each **Member**.
_Avoid_: Conversation, notification group

### Files

**Asset**:
A file managed by **Portal** with a permanent identity independent of its storage location. The same file can appear in a **Folder**, in contributions and as a **Member**'s avatar.
_Avoid_: Attachment, upload, blob, drive file

**Folder**:
A named container in the shared file hierarchy that can belong to a **Group**. The top level of the library is itself a **Folder**.
_Avoid_: Directory, bucket, partition

**Asset Reference**:
A live link to an **Asset** in a GitHub discussion, issue or comment.
_Avoid_: Attachment binding, file association

**Orphan Asset**:
An **Asset** with no **Folder** placement, no **Asset Reference** and no use as an active **Member**'s avatar.
_Avoid_: Dangling upload, dead attachment
