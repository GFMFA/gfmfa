import { type AssetKey, assets } from "./assets.ts";
import {
  type AttachmentBlock,
  type Block,
  type DriveFile,
  type DriveFolder,
  type Entry,
  type InlineToken,
  type Member,
  type Memory,
  type Post,
  type ProseBlock,
  reactions,
  reference,
  type Space,
} from "./types.ts";

const lin = "m-lin",
  design = "m-ming1",
  photo = "m-ming2",
  finance = "m-blank",
  su = "m-su",
  former = "m-deact";
const commons = "sp-commons",
  visual = "sp-visual",
  ops = "sp-ops",
  archive = "sp-arch";
export const prep = "sp-prep";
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
export const members = [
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
export function entry(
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
export function post(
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
    [
      prose(
        "欢迎加入星云。请先在个人页面补全显示名与简介，再前往「全部空间」按需订阅日常协作空间。",
      ),
    ],
    1,
  );
  guide.entries[0].reactions["👍"] = [su];
  guide.entries.push(
    entry(
      guide.id,
      2,
      su,
      [prose("如果找不到对应空间的网盘素材，直接在本帖下方回复即可。")],
      guide.entries[0].id,
    ),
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
      [
        prose(
          "所有展板打样与临时物料按实际核销单结算，已定稿的报价单和参考图保留在本帖附件中供各空间查阅。",
        ),
        attachment("img-poster"),
      ],
      2,
      true,
    ),
    guide,
    post("p-c4", commons, null, su, [
      prose("门厅东侧刚补装了一组 4000K 射灯，明早拍场勘图时顺手复测一下入口展板的反光情况。"),
    ]),
    solo,
    post("p-ops1", ops, "进场安排", su, [prose(mention(lin), "，请确认车辆到场时间。")]),
    post("p-prep1", prep, "筹备会", su, [prose("请在例会前核对预算。")]),
    post("p-arch1", archive, "秋季展台回顾", photo, [attachment("img-arch")]),
    post("p-arch2", archive, "秋季结项记录", lin, [prose("展具已全部归还。")], undefined, true),
  ];
}
export function space(id: string, name: string, managerIds: string[], memberIds?: string[]): Space {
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
export function folder(
  id: string,
  parentId: string | null,
  name: string,
  createdBy = design,
): DriveFolder {
  return { id, parentId, name, createdBy, createdAt: date(), spaceId: visual, status: "live" };
}
export function file(id: string, assetKey: AssetKey, folderId: string | null = null): DriveFile {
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
