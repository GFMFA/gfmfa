# Flat Post Entries, three Day-0 Blocks, and inline Prose extensibility

Nested multi-level reply trees narrow mobile reading width, complicate deletion cascades, and bind storage to one presentation order, while splitting inline images from downloadable attachments turns rendering choices into rigid data types. HQ stores every **Post** as a flat chronological sequence of **Entries** with immutable sequence numbers and one optional opaque `replyToEntryId`, ships three built-in **Blocks** (`Prose`, `Attachment`, and `Reference`) with an inline extension contract inside `Prose`, and keeps **Posts** fixed to their owning **Space**.

## Considered Options

- **Nested multi-level reply trees in storage.** Complicates intermediate deletions and locks persisted data to one layout.
- **Heuristic plain-text reply parsing from `@name` strings.** Breaks on display-name changes, duplicate names, and multi-page chains.
- **Promote a surviving child Entry to anchor when an anchor is removed.** Misattributes sibling replies that targeted the removed anchor; retaining a minimal unavailable anchor row preserves grouping without leaking removed content.
- **Separate image and attachment Blocks or stored layout-container Blocks.** Splitting by rendering choice forces data migrations when audio or video playback arrives, and layout containers turn flat **Block** sequences into nested trees.
- **Place built-in Block types or view modes in `GLOSSARY.md`.** Concrete **Block** types are an open extension catalog rather than closed domain entities.

## Consequences

- Immutable sequence numbers and opaque reply pointers support chronological, reverse chronological, single-level grouped, gallery, and table read projections without rewriting stored **Entries**; removed anchors keep only their sequence number and link structure while degrading to unavailable.
- `Attachment` stores one **Entry**-owned binary handle whose read-time rendering, either an inline safe raster image or an isolated download, is chosen by MIME type, so future media types require no schema migration.
- `Reference` stores only an opaque target kind and ID for **Drive** **Files** and **Folders**, omitting foreign metadata from storage and search projections.
- Keeping **Posts** fixed to one **Space** prevents moving a private **Post** into an open **Space** and bypassing the in-place visibility boundary. Reactions stay lightweight, non-anonymous, and quiet, never counting as collaborator participation that blocks solo-author Trash.
- Parent Trash cascades inherited Trash only to live descendants, preserving independently trashed descendants' original actor, priority, and 30-day clock; **Space Manager** parent sensitive purge force-cascades to all descendants.
