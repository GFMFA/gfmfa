import { useReducer } from "react";
import { type AssetKey, assets } from "./assets.ts";
import {
  type Action,
  type AttachmentBlock,
  actor,
  type Block,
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
  type InlineToken,
  lastManager,
  liveFolder,
  type Member,
  type Memory,
  type Post,
  type ProseBlock,
  type PrototypeController,
  reactions,
  readable,
  reference,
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

const lin = "m-lin",
  design = "m-ming1",
  photo = "m-ming2",
  finance = "m-blank",
  su = "m-su",
  former = "m-deact";
const commons = "sp-commons",
  visual = "sp-visual",
  prep = "sp-prep",
  ops = "sp-ops",
  archive = "sp-arch";
function member(
  id: string,
  displayName: string,
  realName: string,
  bio: string,
  pinyin: string,
  contact?: string,
): Member {
  return {
    id,
    displayName,
    realName,
    bio,
    pinyin,
    contact,
    orgAdmin: id === lin,
    status: id === former ? "deactivated" : "active",
  };
}
const members = [
  member(lin, "林栀", "林栀", "项目统筹", "linzhi lz", "微信 linzhi-ops"),
  member(
    design,
    "阿明",
    "陈明远",
    "平面与画册排版",
    "aming chenmingyuan cmy",
    "手机 138-0000-0102",
  ),
  member(photo, "阿明", "周明辉", "场地摄影与后期", "aming zhouminghui zmh", "微信 zmh-photo"),
  member(finance, "", "许清和", "财务与采购", "xuqinghe xqh"),
  member(su, "苏砚", "苏砚", "活动执行", "suyan sy"),
  member(former, "陆远", "陆远", "往期视觉顾问", "luyuan ly"),
];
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
function prose(...segments: InlineToken[]): ProseBlock {
  return { id: "body", kind: "prose", segments };
}
function attachment(assetKey: AssetKey, caption?: string): AttachmentBlock {
  const { fileName, mimeType, sizeBytes } = assets[assetKey];
  return { id: assetKey, kind: "attachment", assetKey, fileName, mimeType, sizeBytes, caption };
}
const mention = (memberId: string): InlineToken => ({ kind: "mention", memberId });
const cite = (seq: number): InlineToken => ({ kind: "entry_ref", entryId: `p-c1-e${seq}` });
const date = (seq = 0) => new Date(Date.UTC(2026, 10, 12, 1, seq * 8)).toISOString();
function entry(
  postId: string,
  seq: number,
  authorId: string,
  blocks: Block[],
  replyToEntryId?: string | null,
): Entry {
  return {
    id: `${postId}-e${seq}`,
    seq,
    authorId,
    blocks,
    replyToEntryId,
    createdAt: date(seq),
    status: "live",
    reactions: reactions(),
    editHistory: [],
  };
}
function post(
  id: string,
  spaceId: string,
  title: string | null,
  author: string,
  blocks: Block[],
  pinnedAt?: number,
  locked = false,
): Post {
  return {
    id,
    spaceId,
    title,
    pinnedAt,
    locked,
    status: "live",
    entries: [entry(id, 1, author, blocks)],
  };
}
function corpus() {
  const intro = prose(
    "## 门厅与东立面\n\n冬季主视觉用冷蓝，保留入口的暖光。请 ",
    mention(photo),
    " 复核机位。\n\n> 先看远处的识别度，再看近处的小字。\n\n- 东侧拍全景\n- 门厅补细节\n\n| 点位 | 时间 |\n| --- | --- |\n| 东侧 | 09:00 |\n| 门厅 | 15:00 |",
  );
  intro.checklist = [
    { id: "proof", text: "确认打样尺寸", checked: true },
    { id: "light", text: "补拍门厅逆光", checked: false },
  ];
  const main = post(
    "p-c1",
    commons,
    "冬季线下展主视觉与场勘图定稿",
    lin,
    [
      intro,
      attachment("img-poster", "冬季主视觉 · 入口展板与导视台"),
      reference("folder", "survey"),
      reference("file", "east"),
      reference("file", "budget"),
    ],
    3,
  );
  function add(author: string, blocks: Block[], parent?: number) {
    const row = entry(
      main.id,
      main.entries.length + 1,
      author,
      blocks,
      parent ? `p-c1-e${parent}` : null,
    );
    main.entries.push(row);
    return row;
  }
  add(su, [prose("展板底边要避开门厅的踢脚线。")]).status = "trashed";
  add(photo, [prose("按 ", cite(1), " 的构图留了出血，尺寸见附件。"), attachment("pdf-board")], 2);
  add(former, [prose("矢量稿和字体许可分开存放。"), attachment("svg"), attachment("zip")]);
  add(design, [prose("我会按 ", cite(1), " 的色调调整 ", cite(4), " 里的字标。")], 3);
  add(su, []).status = "purged";
  add(
    finance,
    [
      prose(
        "请核对",
        { kind: "link", href: "https://example.org/spec", label: "采购规格" },
        "。\n\n```text\n900 × 1800 mm\n数量：2\n```",
      ),
    ],
    2,
  );
  add(su, [prose(mention(lin), "，门厅下午三点可以进场。")], 1);
  const summary = add(lin, [prose("定稿用东侧全景，门厅光影留给手册内页。")]);
  summary.reactions["👍"] = [photo, su];
  summary.reactions["👀"] = [design];
  add(photo, [prose("我提前半小时布光。")], 8);
  add(design, [prose("手册已经换上新版导视图。")], 6);
  const guide = post(
    "p-c3",
    commons,
    "新成员入驻指引与规范",
    lin,
    [prose("欢迎加入星云。请先在个人页面补全显示名与简介，再前往「全部空间」按需订阅日常协作空间。")],
    1,
  );
  guide.entries[0].reactions["👍"] = [su];
  guide.entries.push(
    entry(guide.id, 2, su, [prose("如果找不到对应空间的网盘素材，直接在本帖下方回复即可。")], guide.entries[0].id),
  );
  const solo = post("p-c5", commons, "周五下午展厅看样安排", lin, [
    prose("下午两点在东门厅集合，重点核对导视台材质色差与地贴防滑度，预计四十分钟结束。"),
  ]);
  solo.entries[0].reactions["👍"] = [su, design];
  return [
    main,
    post(
      "p-c2",
      commons,
      "2026 预算执行口径",
      finance,
      [prose("所有展板打样与临时物料按实际核销单结算，已定稿的报价单和参考图保留在本帖附件中供各空间查阅。"), attachment("img-poster")],
      2,
      true,
    ),
    guide,
    post("p-c4", commons, null, su, [prose("门厅东侧刚补装了一组 4000K 射灯，明早拍场勘图时顺手复测一下入口展板的反光情况。")]),
    solo,
    post("p-ops1", ops, "进场安排", su, [prose(mention(lin), "，请确认车辆到场时间。")]),
    post("p-prep1", prep, "筹备会", su, [prose("请在例会前核对预算。")]),
    post("p-arch1", archive, "秋季展台回顾", photo, [attachment("img-arch")]),
    post("p-arch2", archive, "秋季结项记录", lin, [prose("展具已全部归还。")], undefined, true),
  ];
}
function space(id: string, name: string, managerIds: string[], memberIds?: string[]): Space {
  return {
    id,
    name,
    managerIds,
    memberIds: memberIds ?? [],
    visibility: memberIds ? "private" : "open",
    isCommons: id === commons,
    archived: id === archive,
    subscribed: false,
  };
}
function folder(
  id: string,
  parentId: string | null,
  name: string,
  createdBy = design,
): DriveFolder {
  return { id, parentId, name, createdBy, createdAt: date(), spaceId: visual, status: "live" };
}
function file(id: string, assetKey: AssetKey, folderId: string | null = null): DriveFile {
  const { fileName: name, mimeType, sizeBytes } = assets[assetKey];
  return {
    id,
    assetKey,
    name,
    mimeType,
    sizeBytes,
    folderId,
    spaceId: visual,
    createdBy: design,
    createdAt: date(),
    status: "live",
  };
}
export function initialState(): Memory {
  return {
    nextId: 10,
    organization: { name: "星云", productName: "星云 HQ" },
    actorId: lin,
    actorMode: "member",
    theme: "system",
    toast: "",
    uploadStall: false,
    members: structuredClone(members),
    spaces: [
      space(commons, "Commons", [lin]),
      space(visual, "视觉企划", [lin, photo]),
      space(ops, "后勤保障", []),
      space(prep, "年度筹备组", [su, lin], [lin, su, design]),
      space("sp-hidden", "财务审计", [su], [su, finance]),
      space(archive, "2025 秋季回顾", [lin]),
      space("sp-empty", "新活动草案", []),
    ],
    subscriptions: { [visual]: [lin, design], "sp-empty": [lin, design] },
    cursors: { [lin]: { "p-c1": 7 } },
    readCursors: {},
    posts: corpus(),
    folders: [
      folder("materials", null, "项目素材"),
      folder("winter", "materials", "2026 冬季拍摄"),
      folder("survey", "winter", "场勘参考图"),
      folder("shared-empty", "winter", "协作空目录_周明辉建", photo),
    ],
    files: [
      file("east", "img-east", "survey"),
      file("west", "img-west", "survey"),
      file("hall", "img-hall", "survey"),
      file("book", "pdf-book"),
      file("vector", "svg"),
      file("license", "zip"),
      {
        id: "budget",
        spaceId: prep,
        folderId: null,
        name: "年度预算底稿_保密.pdf",
        mimeType: "application/pdf",
        sizeBytes: 58120,
        createdBy: su,
        createdAt: date(),
        status: "live",
      },
    ],
    invites: [
      {
        id: "invite-1",
        code: "single-valid",
        createdBy: lin,
        createdAt: date(),
        expiresAt: "2027-02-01T00:00:00Z",
        maxUses: 1,
        usedCount: 0,
        revoked: false,
        note: "新同事单次入驻链接",
      },
      {
        id: "invite-2",
        code: "winter",
        createdBy: lin,
        createdAt: date(),
        expiresAt: "2027-02-01T00:00:00Z",
        maxUses: 5,
        usedCount: 2,
        revoked: false,
        note: "冬季展筹备批次",
      },
      {
        id: "invite-3",
        code: "expired-demo",
        createdBy: lin,
        createdAt: date(),
        expiresAt: "2026-01-01T00:00:00Z",
        maxUses: 1,
        usedCount: 0,
        revoked: false,
        expired: true,
      },
      {
        id: "invite-4",
        code: "revoked-demo",
        createdBy: lin,
        createdAt: date(),
        expiresAt: "2027-02-01T00:00:00Z",
        maxUses: 1,
        usedCount: 0,
        revoked: true,
      },
      {
        id: "invite-5",
        code: "exhausted-demo",
        createdBy: lin,
        createdAt: date(),
        expiresAt: "2027-02-01T00:00:00Z",
        maxUses: 1,
        usedCount: 1,
        revoked: false,
      },
    ],
    invitePreviews: [],
    activeInviteCode: "single-valid",
    notices: [
      {
        id: "notice-1",
        spaceId: prep,
        targetKind: "space",
        targetId: prep,
        action: "membership",
        actorId: su,
        at: date(),
      },
    ],
  };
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

function apply(s: Memory, a: Action, at: string): string {
  if (a.type === "return") {
    s.actorMode = "member";
    return "已返回工作台。";
  }
  if (a.type === "select-invite") {
    s.activeInviteCode = a.code;
    return "";
  }
  if (a.type === "redeem-invite") {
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
        (a.role === "manager" &&
          (v.visibility === "open" || v.memberIds.includes(a.memberId))))
    ) {
      return updateSpace(s, a, me, v, manager, at);
    }
    return "空间已归档，仅支持阅读、移除成员与管理延续。";
  }
  return updateSpace(s, a, me, v, manager, at);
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
