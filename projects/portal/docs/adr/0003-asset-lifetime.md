# Keep Asset identity independent of Folder placement

Members can reuse one Asset across the library, contributions and avatars. Portal keeps a permanent identity and the evidence of each use in D1 while Google Drive holds the bytes, so changing one placement preserves the links that other Members rely on. A partial GitHub read can hide live links, so Portal defers cleanup until it has complete evidence of abandonment.

## Considered Options

- **Copy the file for each use** — Moving an inline Asset into the library would duplicate its bytes and split its history.
- **Trash on removal from a Folder** — Removing a placement could break a live Asset Reference or an active Member’s avatar.
