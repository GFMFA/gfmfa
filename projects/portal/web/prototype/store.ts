import { useReducer } from "react";
import { entry, file, folder, initialState, members, post, prep, space } from "./seed.ts";
import {
  type Action,
  actor,
  canCopyAttachment,
  canManageSpace,
  canReadSpace,
  canTrashFolderTree,
  canWriteSpace,
  catchUp,
  cleanBlocks,
  type DriveFile,
  type DriveFolder,
  type Entry,
  type GovernanceNotice,
  lastManager,
  liveFolder,
  type Member,
  type Memory,
  type Post,
  type PrototypeController,
  reactions,
  readable,
  resolveReference,
  type Space,
  toggle,
  treeIds,
  validBlocks,
  view,
} from "./types.ts";

export {
  buildOrderedEntries,
  canCopyAttachment,
  canManageSpace,
  canReadSpace,
  canTrashFolderTree,
  canWriteSpace,
  resolveReference,
} from "./types.ts";

export { initialState };

export function displayMemberName(member: Member) {
  return member.displayName.trim() || member.realName;
}
export function searchMembers(query: string, directory: readonly Member[] = members) {
  const term = query.trim().toLowerCase();
  return directory.filter(
    (m) =>
      m.status === "active" &&
      [m.displayName, m.realName, m.pinyin].some((value) => value.toLowerCase().includes(term)),
  );
}

const denied = "此内容不可用";
const frozen = "帖子已锁定，无法修改内容。";
const pinLimit = "当前空间已置顶 3 篇帖子，请先取消一篇置顶后再操作。";
const managerRequired = "私密空间至少需要一名在职空间管理员。";
function notice(
  s: Memory,
  spaceId: string,
  targetKind: GovernanceNotice["targetKind"],
  targetId: string,
  action: GovernanceNotice["action"],
  at: string,
) {
  s.notices.unshift({
    id: `notice-${s.notices.length + 1}`,
    spaceId,
    targetKind,
    targetId,
    action,
    at,
    actorId: s.actorId,
  });
}
function removeMember(v: Space, id: string) {
  v.managerIds = v.managerIds.filter((m) => m !== id);
  v.memberIds = v.memberIds.filter((m) => m !== id);
}
function driveAction(s: Memory, a: Extract<Action, { targetId: string }>, at: string) {
  const item =
    a.targetKind === "file"
      ? s.files.find((f) => f.id === a.targetId)
      : s.folders.find((f) => f.id === a.targetId);
  if (!item || item.status === "purged" || !canWriteSpace(item.spaceId, s)) return denied;
  const manager = canManageSpace(item.spaceId, s);
  if (!manager && (item.createdBy !== s.actorId || a.type === "purge")) return denied;
  const parent = "parentId" in item ? item.parentId : item.folderId;
  if (!liveFolder(parent, item.spaceId, s)) return denied;
  if (
    a.type === "restore" ? item.status !== "trashed" : a.type !== "purge" && item.status !== "live"
  )
    return denied;
  return changeDriveItem(s, a, item, at);
}
function changeDriveItem(
  s: Memory,
  a: Extract<Action, { targetId: string }>,
  item: DriveFile | DriveFolder,
  at: string,
) {
  if (a.type === "rename") {
    if (!a.name?.trim()) return "请输入名称。";
    item.name = a.name.trim();
    return "已重命名。";
  }
  const ids = "parentId" in item ? treeIds(item.id, s) : new Set<string>();
  if (a.type === "move") {
    if (
      a.parentId === undefined ||
      (a.parentId !== null && ids.has(a.parentId)) ||
      !liveFolder(a.parentId, item.spaceId, s)
    )
      return denied;
    if ("parentId" in item) item.parentId = a.parentId;
    else item.folderId = a.parentId;
    return "已移动。";
  }
  if (a.type === "trash" && "parentId" in item && !canTrashFolderTree(item.id, s))
    return "目录包含其他成员的内容，无法移入回收站。";
  // Only the root is marked for soft deletion; previously trashed children stay trashed on restore.
  if (a.type === "purge") {
    s.files = s.files.filter((f) => f !== item && (!f.folderId || !ids.has(f.folderId)));
    s.folders = s.folders.filter((f) => !ids.has(f.id));
  } else item.status = a.type === "trash" ? "trashed" : "live";
  notice(s, item.spaceId, a.targetKind, item.id, a.type, at);
  return a.type === "restore" ? "已恢复。" : a.type === "trash" ? "已移入回收站。" : "已永久清除。";
}
type PostAction = Extract<Action, { postId: string }>;
type PostLifecycle = Extract<PostAction, { type: "trash" | "restore" | "purge" }>;
function postAction(s: Memory, a: PostAction, at: string) {
  const p = s.posts.find((p) => p.id === a.postId);
  if (!p || p.status === "purged" || !canReadSpace(p.spaceId, s)) return denied;
  const id = s.actorId;
  const e = "entryId" in a ? p.entries.find((e) => e.id === a.entryId) : undefined;
  if (a.type === "read") {
    if (p.status !== "live" || !p.entries.some((e) => e.seq === a.seq && e.status === "live"))
      return denied;
    s.cursors[id] ??= {};
    const cursors = s.cursors[id];
    cursors[p.id] = Math.max(cursors[p.id] ?? 0, a.seq);
    return "已标为已读。";
  }
  if (a.type === "copy") return copyAttachment(s, a, p, e, at);
  if (!canWriteSpace(p.spaceId, s)) return "空间已归档，只能阅读。";
  if (a.type === "trash" || a.type === "restore" || a.type === "purge")
    return moderate(s, a, p, e, at);
  if (p.status !== "live") return denied;
  return updatePost(s, a, p, e, at);
}
function copyAttachment(
  s: Memory,
  a: Extract<PostAction, { type: "copy" }>,
  p: Post,
  e: Entry | undefined,
  at: string,
) {
  const id = s.actorId;
  const b = e?.blocks.find((b) => b.id === a.blockId);
  if (
    !e ||
    b?.kind !== "attachment" ||
    !canCopyAttachment(p.id, e.id, b.id, a.spaceId, s) ||
    !liveFolder(a.folderId, a.spaceId, s)
  )
    return denied;
  s.files.push({
    id: `file-${s.nextId++}`,
    spaceId: a.spaceId,
    folderId: a.folderId,
    name: b.fileName,
    mimeType: b.mimeType,
    sizeBytes: b.sizeBytes,
    assetKey: b.assetKey,
    createdBy: id,
    createdAt: at,
    status: "live",
    copiedFrom: { postId: p.id, entryId: e.id },
  });
  return "已复制到云盘。";
}
function pinsFull(s: Memory, p: Post) {
  return (
    s.posts.filter(
      (other) => other.spaceId === p.spaceId && other.status === "live" && other.pinnedAt != null,
    ).length >= 3
  );
}
function moderate(s: Memory, a: PostLifecycle, p: Post, e: Entry | undefined, at: string) {
  const id = s.actorId;
  const manager = canManageSpace(p.spaceId, s);
  if (a.entryId !== undefined && (!e || p.status !== "live")) return denied;
  const target = e ?? p;
  if (
    target.status === "purged" ||
    (a.type === "restore"
      ? target.status !== "trashed"
      : a.type === "trash" && target.status !== "live")
  )
    return denied;
  const own = e ? e.authorId === id : p.entries.every((row) => row.authorId === id);
  if (!manager && (!own || a.type === "purge" || (p.locked && e))) return denied;
  if (!e && a.type === "restore" && p.pinnedAt != null && pinsFull(s, p)) return pinLimit;
  return changeStatus(s, a, p, e, at);
}
function changeStatus(s: Memory, a: PostLifecycle, p: Post, e: Entry | undefined, at: string) {
  const target = e ?? p;
  if (a.type === "purge") {
    for (const row of e ? [e] : p.entries) {
      row.blocks = [];
      row.editHistory = [];
      row.reactions = reactions();
      row.status = "purged";
      delete row.editedAt;
    }
    if (!e || e.seq === 1) p.title = null;
  } else {
    target.status = a.type === "restore" ? "live" : "trashed";
    if (e && a.type === "trash") e.reactions = reactions();
  }
  notice(s, p.spaceId, e ? "entry" : "post", target.id, a.type, at);
  return a.type === "purge" ? "已永久清除。" : a.type === "restore" ? "已恢复。" : "已移入回收站。";
}
type UpdatePost = Exclude<PostAction, { type: "read" | "copy" }>;
function updatePost(s: Memory, a: UpdatePost, p: Post, e: Entry | undefined, at: string) {
  const id = s.actorId;
  switch (a.type) {
    case "lock":
    case "unlock":
    case "pin":
    case "unpin":
      if (!canManageSpace(p.spaceId, s)) return denied;
      if (a.type === "pin" && p.pinnedAt == null && pinsFull(s, p)) return pinLimit;
      if (a.type === "pin" || a.type === "unpin")
        p.pinnedAt = a.type === "pin" ? Date.parse(at) : null;
      else p.locked = a.type === "lock";
      notice(s, p.spaceId, "post", p.id, a.type, at);
      return "帖子设置已更新。";
  }
  if (p.locked) return frozen;
  if (a.type === "reply") {
    if (
      a.replyToEntryId != null &&
      !p.entries.some((row) => row.id === a.replyToEntryId && row.status === "live")
    )
      return denied;
    if (!validBlocks(a.blocks, s, p)) return "请检查正文、引用或附件。";
    p.entries.push({
      ...entry(p.id, p.entries.length + 1, id, cleanBlocks(a.blocks), a.replyToEntryId),
      createdAt: at,
    });
    return "已发布回复。";
  }
  return updateEntry(s, a, p, e, at);
}
function updateEntry(s: Memory, a: UpdatePost, p: Post, e: Entry | undefined, at: string) {
  const id = s.actorId;
  if (e?.status !== "live") return denied;
  if (a.type === "react") {
    e.reactions[a.symbol] = toggle(e.reactions[a.symbol], id);
    return "回应已更新。";
  }
  if (e.authorId !== id) return "仅作者可以修改。";
  if (a.type === "check") {
    const item = e.blocks
      .flatMap((b) => (b.kind === "prose" ? (b.checklist ?? []) : []))
      .find((i) => i.id === a.itemId);
    if (!item) return denied;
    item.checked = !item.checked;
  } else if (a.type === "edit") {
    if (!validBlocks(a.blocks, s, p)) return "请检查正文、引用或附件。";
    e.blocks = cleanBlocks(a.blocks);
    if (e.seq === 1 && a.title !== undefined) p.title = a.title?.trim() || null;
  } else return denied;
  e.editedAt = at;
  e.editHistory.push({ at, summary: a.type === "check" ? "更新清单" : "编辑正文" });
  return "已保存。";
}

function redeemInvite(s: Memory, a: Extract<Action, { type: "redeem-invite" }>) {
  const link = s.invites.find((i) => i.code === a.code);
  if (!link) return "邀请链接无效。";
  if (link.revoked) return "此邀请链接已被撤销。";
  if (link.expired) return "此邀请链接已过期。";
  if (link.maxUses !== null && link.usedCount >= link.maxUses) return "此邀请链接使用次数已用尽。";
  if (!a.email.includes("@") || !a.realName.trim()) return "请填写有效邮箱和真实姓名。";
  const id = `m-new-${s.nextId++}`;
  const realName = a.realName.trim();
  const displayName = (a.displayName ?? "").trim();
  s.members.push({
    id,
    displayName,
    realName,
    orgAdmin: false,
    status: "active",
    bio: "新加入成员",
    pinyin: `${displayName} ${realName}`.toLowerCase(),
  });
  link.usedCount += 1;
  s.actorId = id;
  s.actorMode = "member";
  return "已完成入驻，已加入 Commons。";
}
function apply(s: Memory, a: Action, at: string): string {
  if (a.type === "return") {
    s.actorMode = "member";
    return "已返回工作台。";
  }
  if (a.type === "select-invite") {
    s.activeInviteCode = a.code;
    return "";
  }
  if (a.type === "redeem-invite") return redeemInvite(s, a);
  const me = actor(s);
  if (!me) return denied;
  if ("targetId" in a) return driveAction(s, a, at);
  if ("postId" in a) return postAction(s, a, at);
  switch (a.type) {
    case "dismiss":
    case "reset":
      return "";
    case "invite-preview":
      s.actorMode = "invite-preview";
      return "";
    case "sign-out":
      s.actorMode = "invite-preview";
      return a.scope === "all" ? "已退出全部设备会话。" : "已退出当前会话。";
    case "actor":
      if (!s.members.some((m) => m.id === a.memberId && m.status === "active")) return denied;
      s.actorId = a.memberId;
      return "已切换成员。";
    case "theme":
      s.theme = a.theme;
      return "已切换外观。";
    case "upload-stall":
      s.uploadStall = !s.uploadStall;
      return s.uploadStall ? "上传已暂停。" : "上传已恢复。";
    case "revoke-private": {
      const v = s.spaces.find((v) => v.id === prep);
      if (v?.visibility !== "private" || !readable(v, s)) return denied;
      if (lastManager(v, me.id, s)) return managerRequired;
      removeMember(v, me.id);
      notice(s, v.id, "space", v.id, "membership", at);
      return "私密空间访问权限已撤销。";
    }
    default:
      return organizationAction(s, a, me, at);
  }
}
function organizationAction(s: Memory, a: Exclude<Action, PostAction>, me: Member, at: string) {
  switch (a.type) {
    case "deactivate": {
      const m = s.members.find((m) => m.id === a.memberId && m.status === "active");
      if (!me.orgAdmin || !m || m.id === me.id) return denied;
      if (s.spaces.some((v) => lastManager(v, m.id, s))) return managerRequired;
      m.status = "deactivated";
      delete m.contact;
      for (const v of s.spaces) removeMember(v, m.id);
      return "成员已停用。";
    }
    case "invite": {
      if (!me.orgAdmin) return denied;
      if (
        !(Date.parse(a.expiresAt) > Date.parse(at)) ||
        (a.maxUses !== null && (!Number.isSafeInteger(a.maxUses) || a.maxUses < 1))
      )
        return "请检查有效期和使用次数。";
      const id = `invite-${s.nextId++}`;
      s.invites.push({
        id,
        code: id,
        createdBy: me.id,
        createdAt: at,
        expiresAt: a.expiresAt,
        maxUses: a.maxUses,
        optionalEmail: a.optionalEmail,
        note: a.note,
        usedCount: 0,
        revoked: false,
      });
      return "邀请链接已创建。";
    }
    case "revoke-invite": {
      const link = s.invites.find((i) => i.id === a.inviteId);
      if (!link || !me.orgAdmin) return denied;
      link.revoked = true;
      return "邀请链接已撤销。";
    }
    case "create-space": {
      if (!a.name.trim()) return "请输入空间名称。";
      const v = space(
        `space-${s.nextId++}`,
        a.name.trim(),
        [me.id],
        a.visibility === "private" ? [me.id] : undefined,
      );
      s.spaces.push(v);
      s.subscriptions[v.id] = [me.id];
      return "空间已创建。";
    }
  }
  if (!("spaceId" in a)) return denied;
  return spaceAction(s, a, me, at);
}
type SpaceAction = Exclude<Extract<Action, { spaceId: string }>, PostAction>;
function spaceAction(s: Memory, a: SpaceAction, me: Member, at: string) {
  const v = s.spaces.find((v) => v.id === a.spaceId);
  if (!v || !readable(v, s)) return denied;
  const manager = canManageSpace(v.id, s);
  if (a.type === "archive" || a.type === "unarchive") {
    if (!manager || v.isCommons) return denied;
    v.archived = a.type === "archive";
    notice(s, v.id, "space", v.id, a.type, at);
    return v.archived ? "空间已归档。" : "空间已恢复。";
  }
  if (v.archived) {
    if (
      a.type === "membership" &&
      manager &&
      (a.role === "remove" ||
        (a.role === "manager" && (v.visibility === "open" || v.memberIds.includes(a.memberId))))
    ) {
      return updateSpace(s, a, me, v, manager, at);
    }
    return "空间已归档，仅支持阅读、移除成员与管理延续。";
  }
  return updateSpace(s, a, me, v, manager, at);
}
function makePrivate(
  s: Memory,
  a: Extract<SpaceAction, { type: "visibility" }>,
  v: Space,
  at: string,
) {
  const activeIds = new Set(s.members.filter((m) => m.status === "active").map((m) => m.id));
  const nextManagers = (a.managerIds ?? v.managerIds).filter((id) => activeIds.has(id));
  if (nextManagers.length === 0) return managerRequired;
  const nextMembers = Array.from(
    new Set([...(a.memberIds ?? nextManagers).filter((id) => activeIds.has(id)), ...nextManagers]),
  );
  v.visibility = "private";
  v.managerIds = nextManagers;
  v.memberIds = nextMembers;
  notice(s, v.id, "space", v.id, a.type, at);
  return "空间已转为私密，未入选成员已失去访问权。";
}
function updateSpace(
  s: Memory,
  a: SpaceAction,
  me: Member,
  v: Space,
  manager: boolean,
  at: string,
) {
  switch (a.type) {
    case "subscribe":
      if (v.isCommons || v.visibility === "private") return denied;
      s.subscriptions[v.id] = toggle(s.subscriptions[v.id] ?? [], me.id);
      return "订阅已更新。";
    case "visibility": {
      if (!manager || v.isCommons || v.visibility === a.visibility) return denied;
      if (v.visibility === "private" && a.visibility === "open")
        return "私密空间不可直接转为开放，请先归档并新建开放空间后显式复制文件。";
      return makePrivate(s, a, v, at);
    }
    case "membership": {
      const id = a.memberId;
      if (!manager || !s.members.some((m) => m.id === id && m.status === "active")) return denied;
      if (a.role !== "manager" && lastManager(v, id, s)) return managerRequired;
      removeMember(v, id);
      if (a.role === "manager") v.managerIds.push(id);
      if (v.visibility === "private" && a.role !== "remove") v.memberIds.push(id);
      notice(s, v.id, "space", v.id, a.type, at);
      return "空间成员已更新。";
    }
    default:
      return createContent(s, a, v, me, at);
  }
}
function createContent(s: Memory, a: SpaceAction, v: Space, me: Member, at: string) {
  switch (a.type) {
    case "create-post": {
      if (!validBlocks(a.blocks, s)) return "请检查正文、引用或附件。";
      const p = post(
        `post-${s.nextId++}`,
        v.id,
        a.title?.trim() || null,
        me.id,
        cleanBlocks(a.blocks),
      );
      p.entries[0].createdAt = at;
      s.posts.push(p);
      return "帖子已发布。";
    }
    case "create-folder":
      if (!a.name.trim() || !liveFolder(a.parentId, v.id, s)) return denied;
      s.folders.push({
        ...folder(`folder-${s.nextId++}`, a.parentId, a.name.trim(), me.id),
        spaceId: v.id,
        createdAt: at,
      });
      return "文件夹已创建。";
    case "upload":
      if (!liveFolder(a.folderId, v.id, s)) return denied;
      if (s.uploadStall) return "上传暂停，请稍后重试。";
      s.files.push({
        ...file(`file-${s.nextId++}`, a.assetKey, a.folderId),
        spaceId: v.id,
        createdBy: me.id,
        createdAt: at,
      });
      return "上传完成。";
    default:
      return denied;
  }
}
export function transition(
  previous: Memory,
  { action, at }: { action: Action; at: string },
): Memory {
  if (action.type === "reset") return { ...initialState(), toast: "已重置。" };
  const s = structuredClone(previous);
  s.toast = apply(s, action, at);
  return s;
}
export function controller(
  memory: Memory,
  dispatch: PrototypeController["dispatch"],
): PrototypeController {
  const state = view(memory);
  return {
    state,
    dispatch,
    actor: actor(state) ?? null,
    catchUp: catchUp(state),
    resolveReference: (ref) => resolveReference(ref, state),
    searchMembers: (query) => searchMembers(query, state.members),
  };
}
export function usePrototypeStore(): PrototypeController {
  const [memory, send] = useReducer(transition, undefined, initialState);
  return controller(memory, (action) => send({ action, at: new Date().toISOString() }));
}
