# Two-tier content lifecycle, bounded binary GC, and non-snooping governance

Treating routine deletion and sensitive-data erasure as one action forces a choice between irreversible accidental loss and leaked secrets lingering in edit history and backups. Meanwhile, **Org Admin** non-snooping without stewardship continuity deadlocks a private **Space** whenever its last **Space Manager** is deactivated. HQ splits deletion into a recoverable 30-day **Space**-scoped Trash and an immediate sensitive purge, tracks physical binaries through bounded reachability garbage collection, freezes all content writes on archived **Spaces**, and maintains deadlock-free non-snooping stewardship.

## Considered Options

- **Single-tier hard delete or soft delete only.** Hard delete makes routine mistakes irreversible because Google Drive deletes cannot be undone, while soft delete leaves leaked credentials recoverable from edit history and backups.
- **Single-pass binary GC or naive reference counting.** Single-pass sweeps delete in-flight uploads, break mid-sweep restores, disrupt exports, and fail to converge under Drive API errors.
- **Unilateral author deletion of multi-participant Posts or silent moderation edits.** Letting an opening author wipe collaborators' replies or letting any role silently rewrite another **Member**'s authored **Blocks** violates peer authorship integrity.
- **Org Admin override into managerless private Spaces or writes inside archived Spaces.** Entering an active private **Space** breaks the non-snooping boundary, and mutating archived content weakens the read-only freeze when reversible unarchival handles rare late redactions.

## Consequences

- Authors cannot unilaterally trash a **Post** while live or Trash collaborator replies or **Block** participation remain; they may retract into 30-day Trash or sensitively purge only their own non-participatory **Blocks**, reserving whole-**Post** removal to **Space Managers**.
- **Space Manager** Trash takes priority over author restoration and purge. Immediate sensitive purge atomically scrubs live data, edit history, and indexes, then queues idempotent background deletion of unreachable physical binaries.
- Every non-orphaned private **Space** keeps at least one active **Space Manager** through voluntary handover or automatic promotion of the earliest-joined active **Member** on deactivation, even while archived. **Org Admins** fall back only on **Commons** and managerless open **Spaces**, and may blindly dispose of orphaned private **Spaces** only after zero active **Members** remain.
- Archiving freezes content writes while leaving stewardship, access revocation, and background GC active; **Space**-scoped governance traces stay operator-only D1 metadata logs with no free-text reasons.
