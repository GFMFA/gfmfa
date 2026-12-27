import type { AssetKey } from "./assets.ts";

export type ThemePreference = "system" | "light" | "dark";
export type EntryOrderMode = "asc" | "desc" | "smart";
export type ReactionSymbol = "👍" | "👀" | "❤️" | "🎉" | "🤔";
export type Variant = "A" | "B" | "C";
type Status = "live" | "trashed" | "purged";
export interface Organization {
  name: string;
  productName: string;
}
export interface Member {
  id: string;
  displayName: string;
  realName: string;
  orgAdmin: boolean;
  status: "active" | "deactivated";
  bio: string;
  contact?: string;
  pinyin: string;
}
export type OrgAdmin = Member & { orgAdmin: true };
export interface Space {
  id: string;
  name: string;
  isCommons: boolean;
  visibility: "open" | "private";
  archived: boolean;
  memberIds: string[];
  managerIds: string[];
  subscribed: boolean;
}
export type Commons = Space & { isCommons: true; visibility: "open" };
export type SpaceManager = { spaceId: string; memberId: string };
export type InlineToken =
  | string
  | { kind: "mention"; memberId: string }
  | { kind: "link"; href: string; label: string }
  | { kind: "entry_ref"; entryId: string };
export interface ProseBlock {
  kind: "prose";
  id: string;
  segments: InlineToken[];
  checklist?: { id: string; text: string; checked: boolean }[];
}
export interface AttachmentBlock {
  kind: "attachment";
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  caption?: string;
  assetKey?: AssetKey;
  uploading?: boolean;
  uploadError?: string;
}
export interface ReferenceBlock {
  kind: "reference";
  id: string;
  targetKind: "file" | "folder";
  targetId: string;
}
export type Block = ProseBlock | AttachmentBlock | ReferenceBlock;
export interface Entry {
  id: string;
  seq: number;
  authorId: string;
  createdAt: string;
  editedAt?: string;
  replyToEntryId?: string | null;
  blocks: Block[];
  status: Status;
  reactions: Record<ReactionSymbol, string[]>;
  editHistory: { at: string; summary: string }[];
}
export interface Post {
  id: string;
  spaceId: string;
  title: string | null;
  locked: boolean;
  status: Status;
  pinnedAt?: number | null;
  entries: Entry[];
}
interface DriveItem {
  id: string;
  spaceId: string;
  name: string;
  createdBy: string;
  createdAt: string;
  status: Status;
}
export interface DriveFolder extends DriveItem {
  parentId: string | null;
}
export interface DriveFile extends DriveItem {
  folderId: string | null;
  mimeType: string;
  sizeBytes: number;
  assetKey?: AssetKey;
  copiedFrom?: { postId: string; entryId: string };
}
export type Folder = DriveFolder;
export type File = DriveFile;
export interface Drive {
  folders: Folder[];
  files: File[];
}
export interface InviteLink {
  id: string;
  code: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  maxUses: number | null;
  usedCount: number;
  revoked: boolean;
  expired?: boolean;
  note?: string;
  optionalEmail?: string;
}
export interface CatchUpItem {
  spaceId: string;
  postId: string;
  entryId: string;
  seq: number;
  kind: "direct" | "unread";
}
export interface GovernanceNotice {
  id: string;
  spaceId: string;
  targetKind: "post" | "entry" | "file" | "folder" | "space";
  targetId: string;
  action:
    | "trash"
    | "restore"
    | "purge"
    | "lock"
    | "unlock"
    | "archive"
    | "unarchive"
    | "pin"
    | "unpin"
    | "membership"
    | "visibility";
  at: string;
  actorId: string;
}
export interface InvitePreviewOption {
  code: string;
  label: string;
  status: "valid" | "expired" | "revoked" | "exhausted";
}
export interface PrototypeState extends Drive {
  organization: Organization;
  members: Member[];
  actorId: string;
  actorMode: "member" | "invite-preview";
  spaces: Space[];
  posts: Post[];
  invites: InviteLink[];
  invitePreviews: InvitePreviewOption[];
  activeInviteCode: string;
  notices: GovernanceNotice[];
  theme: ThemePreference;
  uploadStall: boolean;
  toast: string;
  readCursors: Record<string, number>;
}
export type Snapshot<T> = { readonly [K in keyof T]: Snapshot<T[K]> };
export type State = Snapshot<PrototypeState>;
export type OrderedEntry = {
  id: string;
  seq: number;
  entry: Snapshot<Entry> | null;
  anchorId: string | null;
  placeholder: string | null;
};
type Lifecycle = "trash" | "restore" | "purge";
export type Action =
  | { type: "reset" | "invite-preview" | "return" | "revoke-private" | "upload-stall" | "dismiss" }
  | { type: "actor"; memberId: string }
  | { type: "theme"; theme: ThemePreference }
  | { type: "subscribe" | "archive" | "unarchive"; spaceId: string }
  | {
      type: "visibility";
      spaceId: string;
      visibility: Space["visibility"];
      memberIds?: string[];
      managerIds?: string[];
    }
  | { type: "redeem-invite"; code: string; email: string; realName: string; displayName?: string }
  | { type: "select-invite"; code: string }
  | { type: "sign-out"; scope: "current" | "all" }
  | { type: "membership"; spaceId: string; memberId: string; role: "manager" | "member" | "remove" }
  | { type: "create-space"; name: string; visibility: Space["visibility"] }
  | {
      type: "invite";
      expiresAt: string;
      maxUses: number | null;
      note?: string;
      optionalEmail?: string;
    }
  | { type: "revoke-invite"; inviteId: string }
  | { type: "deactivate"; memberId: string }
  | { type: "read"; postId: string; seq: number }
  | { type: "create-post"; spaceId: string; title: string | null; blocks: Block[] }
  | { type: "reply"; postId: string; replyToEntryId?: string | null; blocks: Block[] }
  | { type: "edit"; postId: string; entryId: string; blocks: Block[]; title?: string | null }
  | { type: "check"; postId: string; entryId: string; itemId: string }
  | { type: "react"; postId: string; entryId: string; symbol: ReactionSymbol }
  | { type: "pin" | "unpin" | "lock" | "unlock"; postId: string }
  | { type: Lifecycle; postId: string; entryId?: string }
  | {
      type: "copy";
      postId: string;
      entryId: string;
      blockId: string;
      spaceId: string;
      folderId: string | null;
    }
  | { type: "create-folder"; spaceId: string; parentId: string | null; name: string }
  | { type: "upload"; spaceId: string; folderId: string | null; assetKey: AssetKey }
  | {
      type: Lifecycle | "rename" | "move";
      targetKind: "file" | "folder";
      targetId: string;
      name?: string;
      parentId?: string | null;
    };
export interface PrototypeController {
  readonly state: State;
  readonly actor: Snapshot<Member> | null;
  readonly catchUp: readonly Snapshot<CatchUpItem>[];
  readonly resolveReference: (ref: ReferenceBlock) => Snapshot<DriveFile | DriveFolder> | null;
  readonly searchMembers: (query: string) => readonly Snapshot<Member>[];
  readonly dispatch: (action: Action) => void;
}

// Domain rules and the actor-visible projection share a single permission boundary.
export function reference(
  targetKind: ReferenceBlock["targetKind"],
  targetId: string,
): ReferenceBlock {
  return { kind: "reference", id: `ref-${targetId}`, targetKind, targetId };
}

export const reactions = (): Entry["reactions"] => ({
  "👍": [],
  "👀": [],
  "❤️": [],
  "🎉": [],
  "🤔": [],
});

export interface Memory extends PrototypeState {
  nextId: number;
  subscriptions: Record<string, string[]>;
  cursors: Record<string, Record<string, number>>;
}

export function buildOrderedEntries(post: Snapshot<Post>, mode: EntryOrderMode): OrderedEntry[] {
  const entries = [...post.entries].sort((a, b) => a.seq - b.seq);
  const first = entries.shift();
  if (!first || post.status !== "live") return [];
  const row = (e: Snapshot<Entry>, anchorId: string | null = null): OrderedEntry => ({
    id: e.id,
    seq: e.seq,
    entry: e.status === "live" ? e : null,
    placeholder: e.status === "live" ? null : `#${e.seq} · 此内容不可用`,
    anchorId,
  });
  const rows = [row(first)];
  if (mode !== "smart") {
    if (mode === "desc") entries.reverse();
    return rows.concat(entries.filter((e) => e.status === "live").map((e) => row(e)));
  }
  // Register unavailable ancestors too: a live child never becomes a replacement anchor.
  const roots = new Map<string, string>();
  const groups = new Map<string, OrderedEntry[]>();
  for (const e of entries) {
    const root = e.replyToEntryId && roots.get(e.replyToEntryId);
    roots.set(e.id, root || e.id);
    if (!root) groups.set(e.id, [row(e)]);
    else if (e.status === "live") groups.get(root)?.push(row(e, root));
  }
  for (const group of groups.values()) if (group[0].entry || group.length > 1) rows.push(...group);
  return rows;
}
export function actor(s: State) {
  return s.actorMode === "member"
    ? s.members.find((m) => m.id === s.actorId && m.status === "active")
    : undefined;
}
export function readable(space: Snapshot<Space>, s: State) {
  return !!actor(s) && (space.visibility === "open" || space.memberIds.includes(s.actorId));
}
export function canReadSpace(spaceId: string, s: State) {
  return s.spaces.some((v) => v.id === spaceId && readable(v, s));
}
export function canWriteSpace(spaceId: string, s: State) {
  return s.spaces.some((v) => v.id === spaceId && !v.archived && readable(v, s));
}
export function hasManager(space: Snapshot<Space>, s: State) {
  return s.members.some((m) => m.status === "active" && space.managerIds.includes(m.id));
}
export function canManageSpace(spaceId: string, s: State) {
  const space = s.spaces.find((v) => v.id === spaceId);
  return (
    !!space &&
    readable(space, s) &&
    (space.managerIds.includes(s.actorId) ||
      (space.visibility === "open" && !hasManager(space, s) && !!actor(s)?.orgAdmin))
  );
}
export function liveFolder(id: string | null, spaceId: string, s: State): boolean {
  if (id === null) return true;
  const folder = s.folders.find((f) => f.id === id && f.spaceId === spaceId && f.status === "live");
  return !!folder && liveFolder(folder.parentId, spaceId, s);
}
export function resolveReference(ref: ReferenceBlock, s: State) {
  const item =
    ref.targetKind === "file"
      ? s.files.find((f) => f.id === ref.targetId)
      : s.folders.find((f) => f.id === ref.targetId);
  if (item?.status !== "live" || !canReadSpace(item.spaceId, s)) return null;
  return liveFolder("parentId" in item ? item.parentId : item.folderId, item.spaceId, s)
    ? item
    : null;
}
export function treeIds(id: string, s: State) {
  const ids = new Set([id]);
  for (const parent of ids)
    for (const child of s.folders) if (child.parentId === parent) ids.add(child.id);
  return ids;
}
export function canTrashFolderTree(id: string, s: State) {
  const root = resolveReference(reference("folder", id), s);
  if (!root || !canWriteSpace(root.spaceId, s)) return false;
  if (canManageSpace(root.spaceId, s)) return true;
  const ids = treeIds(id, s);
  return (
    s.folders.every((f) => !ids.has(f.id) || f.status === "purged" || f.createdBy === s.actorId) &&
    s.files.every(
      (f) =>
        !f.folderId || !ids.has(f.folderId) || f.status === "purged" || f.createdBy === s.actorId,
    )
  );
}
export function canCopyAttachment(
  postId: string,
  entryId: string,
  blockId: string,
  destination: string,
  s: State,
) {
  const p = s.posts.find((p) => p.id === postId && p.status === "live");
  const e = p?.entries.find((e) => e.id === entryId && e.status === "live");
  return (
    !!p &&
    canReadSpace(p.spaceId, s) &&
    canWriteSpace(destination, s) &&
    !!e?.blocks.some(
      (b) => b.id === blockId && b.kind === "attachment" && !b.uploading && !b.uploadError,
    )
  );
}

function unavailable(e: Entry): Entry {
  return {
    id: e.id,
    seq: e.seq,
    authorId: "",
    createdAt: "",
    replyToEntryId: e.replyToEntryId,
    status: "trashed",
    blocks: [],
    reactions: reactions(),
    editHistory: [],
  };
}
export function view(s: Memory): PrototypeState {
  const me = actor(s);
  const spaces = s.spaces
    .filter((v) => readable(v, s))
    .map((v) => ({
      ...v,
      subscribed:
        v.isCommons || v.visibility === "private" || !!s.subscriptions[v.id]?.includes(s.actorId),
    }));
  const visible = new Set(spaces.map((v) => v.id));
  const posts = s.posts
    .filter(
      (p) =>
        visible.has(p.spaceId) &&
        p.status !== "purged" &&
        (p.status === "live" ||
          canManageSpace(p.spaceId, s) ||
          p.entries[0]?.authorId === s.actorId),
    )
    .map((p) => ({
      ...p,
      title: p.entries[0]?.status === "live" ? p.title : null,
      entries: p.entries.map((e) => (e.status === "live" ? e : unavailable(e))),
    }));
  function visibleItem(f: DriveFolder | DriveFile) {
    return (
      visible.has(f.spaceId) &&
      liveFolder("parentId" in f ? f.parentId : f.folderId, f.spaceId, s) &&
      f.status !== "purged" &&
      (f.status === "live" || f.createdBy === s.actorId || canManageSpace(f.spaceId, s))
    );
  }
  const files = s.files.filter(visibleItem).map((f) => ({
    ...f,
    copiedFrom: posts.some(
      (p) =>
        p.id === f.copiedFrom?.postId &&
        p.status === "live" &&
        p.entries.some((e) => e.id === f.copiedFrom?.entryId && e.status === "live"),
    )
      ? f.copiedFrom
      : undefined,
  }));
  const invitePreviews: InvitePreviewOption[] = s.invites.map((i) => ({
    code: i.code,
    label: i.revoked
      ? "已撤销链接"
      : i.expired
        ? "已过期链接"
        : i.maxUses !== null && i.usedCount >= i.maxUses
          ? "次数已用尽链接"
          : i.maxUses === 1
            ? "单次有效链接"
            : "多次有效链接",
    status: i.revoked
      ? "revoked"
      : i.expired
        ? "expired"
        : i.maxUses !== null && i.usedCount >= i.maxUses
          ? "exhausted"
          : "valid",
  }));
  return {
    organization: me ? s.organization : { name: "", productName: "" },
    actorMode: s.actorMode,
    actorId: me?.id ?? "",
    theme: s.theme,
    toast: s.toast,
    uploadStall: !!me && s.uploadStall,
    members: me ? s.members : [],
    spaces,
    posts,
    files,
    folders: s.folders.filter(visibleItem),
    notices: s.notices.filter((n) => visible.has(n.spaceId)),
    invites: me?.orgAdmin ? s.invites : [],
    invitePreviews,
    activeInviteCode: s.activeInviteCode,
    readCursors: Object.fromEntries(posts.map((p) => [p.id, s.cursors[s.actorId]?.[p.id] ?? 0])),
  };
}
export function catchUp(s: State) {
  const items: CatchUpItem[] = [];
  for (const p of s.posts) {
    const space = s.spaces.find((v) => v.id === p.spaceId);
    if (p.status !== "live" || !space || space.archived) continue;
    for (const e of p.entries) {
      if (e.status !== "live" || e.authorId === s.actorId || e.seq <= (s.readCursors[p.id] ?? 0))
        continue;
      const direct =
        p.entries.some(
          (other) =>
            other.id === e.replyToEntryId &&
            other.status === "live" &&
            other.authorId === s.actorId,
        ) ||
        e.blocks.some(
          (b) =>
            b.kind === "prose" &&
            b.segments.some(
              (t) => typeof t !== "string" && t.kind === "mention" && t.memberId === s.actorId,
            ),
        );
      if (direct || space.subscribed)
        items.push({
          spaceId: p.spaceId,
          postId: p.id,
          entryId: e.id,
          seq: e.seq,
          kind: direct ? "direct" : "unread",
        });
    }
  }
  return items;
}

export function lastManager(v: Space, id: string, s: State) {
  return (
    v.visibility === "private" &&
    v.managerIds.includes(id) &&
    !hasManager({ ...v, managerIds: v.managerIds.filter((m) => m !== id) }, s)
  );
}
export function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id];
}
export function validBlocks(blocks: Block[], s: Memory, p?: Post) {
  if (!blocks.length || new Set(blocks.map((b) => b.id)).size !== blocks.length) return false;
  return blocks.every((b) => {
    switch (b.kind) {
      case "attachment":
        return !b.uploading && !b.uploadError;
      case "reference":
        return !!resolveReference(b, s);
      default:
        return b.segments.every((t) => {
          if (typeof t === "string") return true;
          if (t.kind === "mention")
            return s.members.some((m) => m.id === t.memberId && m.status === "active");
          if (t.kind === "entry_ref")
            return p?.entries.some((e) => e.id === t.entryId && e.status === "live");
          return /^https?:\/\//i.test(t.href);
        });
    }
  });
}
// Store identifiers only, even if a picker supplies extra presentation fields.
export function cleanBlocks(blocks: Block[]): Block[] {
  return blocks.map((b) =>
    b.kind === "reference"
      ? { ...reference(b.targetKind, b.targetId), id: b.id }
      : structuredClone(b),
  );
}
