// Day-0 prototype: one inset workspace, edge-to-edge on phones.
import {
  ArrowLeft,
  Ban,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Ellipsis,
  FileText,
  Folder,
  FolderPlus,
  Hash,
  ImageIcon,
  LayoutGrid,
  Link2,
  List,
  LockKeyhole,
  Paperclip,
  Pin,
  Plus,
  Users,
  X,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import Markdown from "react-markdown";
import { type AssetKey, assets } from "../assets.ts";
import { displayMemberName as nameOf } from "../store.ts";
import {
  type Action,
  type Block,
  buildOrderedEntries,
  canManageSpace,
  canTrashFolderTree,
  canWriteSpace,
  type DriveFile,
  type DriveFolder,
  type Entry,
  type EntryOrderMode,
  type InlineToken,
  type Post,
  type PrototypeController,
  type ReactionSymbol,
  reference,
  type Snapshot,
  type Space,
  type State,
  treeIds,
} from "../types.ts";
import "./variant-a.css";

type Item = Snapshot<DriveFile | DriveFolder>;
type Thread = Snapshot<Post>;
type Row = Snapshot<Entry>;
type Room = Snapshot<Space>;
type Tab = "帖子" | "网盘" | "管理";
type Page = "动态" | "成员" | "个人" | "全部空间";
type Panel =
  | {
      kind: "切换空间" | "邀请链接" | "管理" | "上传文件" | "新建文件夹";
    }
  | { kind: "成员资料"; id: string }
  | { kind: "文件详情"; id: string }
  | { kind: "预览"; file: Media; name: string }
  | { kind: "复制到网盘"; postId: string; entryId: string; blockId: string }
  | { kind: "发新帖" | "回复" | "编辑"; entryId?: string; share?: string }
  | { kind: "回应"; entryId: string }
  | { kind: "帖子设置" }
  | { kind: "确认永久清除"; action: Action };
type Route = {
  page?: Page;
  spaceId: string;
  tab: Tab;
  folderId?: string | null;
  postId?: string;
  anchor?: string;
};
type UI = PrototypeController & {
  space: Room;
  manager: boolean;
  open: (panel: Panel | null) => void;
  go: (route: Route) => void;
  showPage: (page: Page) => void;
  finish: (action: Action) => void;
};
const Context = createContext<UI | null>(null);
function useUI() {
  const ui = useContext(Context);
  if (!ui) throw Error("Missing workspace");
  return ui;
}
function date(value: string) {
  return value.slice(5, 10);
}
function fullName(m: State["members"][number]) {
  return nameOf(m) === m.realName ? m.realName : nameOf(m) + "（" + m.realName + "）";
}
function heading(p: Thread) {
  const first = p.entries[0]?.blocks[0];
  if (p.title) return p.title;
  if (first?.kind === "attachment") return first.fileName;
  if (first?.kind === "reference") return "网盘引用";
  return (
    first?.segments
      .filter((t) => typeof t === "string")
      .join("")
      .trim()
      .slice(0, 90) || (first ? "查看帖子" : "此内容不可用")
  );
}
function Invite({ ctrl }: { ctrl: PrototypeController }) {
  const invite = ctrl.state.invitePreviews.find((i) => i.code === ctrl.state.activeInviteCode);
  const [email, setEmail] = useState("");
  const [activate, next] = useState(false);
  const reasons = {
    expired: "此邀请链接已过期",
    revoked: "此邀请链接已被撤销",
    exhausted: "此邀请链接使用次数已用尽",
  };
  return (
    <main className="va-invite">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (invite?.status !== "valid") return;
          if (!activate) {
            next(true);
            return;
          }
          const data = new FormData(e.currentTarget);
          ctrl.dispatch({
            type: "redeem-invite",
            code: invite.code,
            email,
            realName: String(data.get("real")).trim(),
            displayName: String(data.get("display")).trim(),
          });
        }}
      >
        <svg
          className="va-arch"
          viewBox="0 0 56 56"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path d="M9 47V25a19 19 0 0 1 38 0v22M16 47V25a12 12 0 0 1 24 0v22M4 47h48" />
          <path d="M22 47V25l12-5v27" fill="currentColor" />
        </svg>
        <h1>你收到了一份私密协作家园邀请</h1>
        {invite?.status === "valid" ? (
          <>
            <p>验证本人邮箱后即可加入并查看所属空间。</p>
            <ol className="va-steps">
              <li aria-current={!activate ? "step" : undefined}>
                <span>{activate ? <Check /> : 1}</span>验证邮箱
              </li>
              <li aria-current={activate ? "step" : undefined}>
                <span>2</span>填写姓名
              </li>
            </ol>
            <div className="va-stack" key={activate ? "name" : "email"}>
              {activate ? (
                <>
                  <div className="va-between">
                    <span>{email}</span>
                    <button type="button" onClick={() => next(false)}>
                      修改邮箱
                    </button>
                  </div>
                  <label>
                    真实姓名
                    <input name="real" autoComplete="name" required pattern={".*\\S.*"} />
                  </label>
                  <label>
                    显示名（选填）
                    <input
                      name="display"
                      autoComplete="nickname"
                      placeholder="留空时使用真实姓名"
                    />
                  </label>
                </>
              ) : (
                <label>
                  邮箱
                  <input
                    required
                    type="email"
                    autoComplete="email"
                    placeholder="name@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
              )}
              <button className="va-primary" type="submit">
                {activate ? "激活账户" : "继续验证邮箱"}
              </button>
            </div>
            <p className="va-note">仅查看此邀请页不会消耗使用次数。</p>
          </>
        ) : (
          <section className="va-invalid" role="status">
            <Ban />
            <h2>{invite ? reasons[invite.status] : "此邀请链接无效"}</h2>
            <p>请联系邀请你加入的组织管理员获取新链接。</p>
          </section>
        )}
      </form>
    </main>
  );
}
function initial(member: State["members"][number]) {
  const name = nameOf(member);
  return name === "阿明" ? "明" : name[0];
}
function Person({ id, mention = false }: { id: string; mention?: boolean }) {
  const { state, open } = useUI();
  const m = state.members.find((m) => m.id === id);
  return m ? (
    <button type="button" className="va-person" onClick={() => open({ kind: "成员资料", id })}>
      {mention ? "@" : ""}
      {nameOf(m)}
    </button>
  ) : (
    <>此内容不可用</>
  );
}

function Avatar({ id }: { id: string }) {
  const { state, open } = useUI();
  const member = state.members.find((m) => m.id === id);
  if (!member) return null;
  return (
    <button
      type="button"
      className="va-avatar"
      data-member={id}
      aria-label={fullName(member) + "的资料"}
      onClick={() => open({ kind: "成员资料", id })}
    >
      {initial(member)}
    </button>
  );
}
function excerpt(p: Thread, s: State) {
  const prose = p.entries[0].blocks.find((b) => b.kind === "prose");
  return prose?.segments
    .map((t) => {
      if (typeof t === "string") return t;
      if (t.kind === "link") return t.label;
      if (t.kind === "entry_ref") {
        const row = p.entries.find((e) => e.id === t.entryId && e.status === "live");
        return row ? "#" + row.seq : "此内容不可用";
      }
      const m = s.members.find((m) => m.id === t.memberId);
      return m ? "@" + nameOf(m) : "此内容不可用";
    })
    .join("")
    .replace(/^#{1,6} .*\n+/, "")
    .split(/\n\s*\n/)[0]
    .replace(/^>\s*/, "")
    .trim();
}
function Posts({ posts }: { posts: readonly Thread[] }) {
  const { go, state, space, open } = useUI();
  if (!posts.length)
    return (
      <div className="va-empty">
        暂无帖子
        {!space.archived && (
          <button type="button" onClick={() => open({ kind: "发新帖" })}>
            发新帖
          </button>
        )}
      </div>
    );
  return (
    <div className="va-feed">
      {[...posts]
        .sort(
          (a, b) =>
            (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) ||
            b.entries[0].createdAt.localeCompare(a.entries[0].createdAt),
        )
        .map((p) => {
          const first = p.entries[0];
          const replies = p.entries.filter((e) => e.status === "live" && e.seq > 1).length;
          const blocks = p.entries.flatMap((e) => e.blocks);
          const images = blocks.flatMap((b) => {
            const data = b.kind === "attachment" && preview(b);
            return data && "url" in data ? [data] : [];
          });
          const refs = first.blocks.filter((b) => b.kind === "reference").length;
          const attachments = first.blocks.filter((b) => b.kind === "attachment").length;
          const text = excerpt(p, state);
          const read = () => go({ spaceId: p.spaceId, tab: "帖子", postId: p.id });
          return (
            <article key={p.id} className="va-post" data-pinned={p.pinnedAt != null}>
              <Avatar id={first.authorId} />
              <div className="va-byline">
                {first.status === "live" && (
                  <>
                    <Person id={first.authorId} />
                    <span>{date(first.createdAt)}</span>
                  </>
                )}
                {p.pinnedAt != null && <Pin aria-label="已置顶" />}
                {p.locked && <span className="va-tag">已锁定</span>}
              </div>
              <div className="va-summary">
                <button type="button" className="va-title" onClick={read}>
                  {p.title || text || heading(p)}
                </button>
                {p.title && text && <div className="va-excerpt">{text}</div>}
              </div>
              {images[0] && <img className="va-thumb" alt="" src={images[0].url} />}
              <div className="va-meta">
                <span>{replies} 条回复</span>
                {images.length > 0 ? (
                  <span>{images.length} 张图片</span>
                ) : (
                  attachments > 0 && <span>{attachments} 个附件</span>
                )}
                {refs > 0 && <span>{refs} 项引用</span>}
              </div>
            </article>
          );
        })}
    </div>
  );
}
function Spaces({ all }: { all: boolean }) {
  const { state: s, go, space, showPage, dispatch } = useUI();
  function row(v: Room) {
    return (
      <div key={v.id} className="va-line">
        <button
          type="button"
          className="va-choice"
          aria-current={space.id === v.id}
          onClick={() => go({ spaceId: v.id, tab: "帖子" })}
        >
          {v.visibility === "private" ? <LockKeyhole /> : <Hash />}
          {v.name}
          {all && v.id === space.id && <Check className="va-end" />}
        </button>
        {all && !v.isCommons && !v.archived && v.visibility === "open" && (
          <button type="button" onClick={() => dispatch({ type: "subscribe", spaceId: v.id })}>
            {v.subscribed ? "取消订阅" : "订阅"}
          </button>
        )}
      </div>
    );
  }
  const active = s.spaces.filter((v) => !v.archived);
  return (
    <div className="va-stack">
      {active.filter((v) => v.isCommons).map(row)}
      {active
        .filter((v) => !v.isCommons && v.visibility === "open" && (all || v.subscribed))
        .map(row)}
      {active.filter((v) => v.visibility === "private").map(row)}
      {all ? (
        <>
          <h2>已归档 · 只读</h2>
          {s.spaces.filter((v) => v.archived).map(row)}
          <form
            className="va-line"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              dispatch({
                type: "create-space",
                name: String(data.get("name")),
                visibility: data.get("visibility") === "private" ? "private" : "open",
              });
              e.currentTarget.reset();
            }}
          >
            <input name="name" placeholder="空间名称" aria-label="空间名称" required />
            <select name="visibility" aria-label="可见性">
              <option value="open">开放</option>
              <option value="private">私密</option>
            </select>
            <button type="submit">新建</button>
          </form>
        </>
      ) : (
        <button className="va-choice va-all" type="button" onClick={() => showPage("全部空间")}>
          <LayoutGrid />
          全部空间
          <ChevronRight className="va-end" />
        </button>
      )}
    </div>
  );
}
const actions = {
  trash: "移入回收站",
  restore: "恢复",
  purge: "永久清除",
  lock: "锁定",
  unlock: "解锁",
  pin: "置顶",
  unpin: "取消置顶",
  archive: "归档",
  unarchive: "取消归档",
  membership: "更新成员",
  visibility: "更改可见性",
};
function Activity() {
  const { state: s, catchUp, dispatch, go } = useUI();
  return (
    <div className="va-stack">
      {(["direct", "unread"] as const).map((kind) => {
        const items = catchUp.filter((i) => i.kind === kind);
        return (
          <section className="va-inbox" key={kind}>
            <h2 className="va-between">
              {kind === "direct" ? "直接协作" : "订阅未读"}
              <span className="va-note">{items.length}</span>
            </h2>
            {!items.length && <p className="va-note">暂无未读</p>}
            {items.map((i) => {
              const p = s.posts.find((p) => p.id === i.postId);
              return (
                p && (
                  <div className="va-line va-rule" key={i.entryId}>
                    <button
                      type="button"
                      className="va-choice"
                      onClick={() =>
                        go({ spaceId: p.spaceId, tab: "帖子", postId: p.id, anchor: i.entryId })
                      }
                    >
                      <span>
                        {heading(p)}
                        <small>
                          {s.spaces.find((v) => v.id === p.spaceId)?.name} · #{i.seq}
                        </small>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => dispatch({ type: "read", postId: p.id, seq: i.seq })}
                    >
                      标为已读
                    </button>
                  </div>
                )
              );
            })}
          </section>
        );
      })}
      <section className="va-notices">
        <h2>治理通知</h2>
        {!s.notices.length && <p className="va-note">暂无通知</p>}
        {s.notices.map((n) => (
          <div className="va-note" key={n.id}>
            {date(n.at)} · {s.spaces.find((v) => v.id === n.spaceId)?.name} · {actions[n.action]}
          </div>
        ))}
      </section>
    </div>
  );
}
function Directory() {
  const { actor, searchMembers, open } = useUI();
  const [query, search] = useState("");
  return (
    <div className="va-stack">
      <div className="va-line">
        <input
          type="search"
          placeholder="搜索姓名或拼音"
          aria-label="搜索成员"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {actor?.orgAdmin && (
          <button type="button" onClick={() => open({ kind: "邀请链接" })}>
            邀请成员
          </button>
        )}
      </div>
      {searchMembers(query).map((m) => (
        <button
          type="button"
          className="va-choice"
          key={m.id}
          onClick={() => open({ kind: "成员资料", id: m.id })}
        >
          <span className="va-avatar" data-member={m.id}>
            {initial(m)}
          </span>
          {nameOf(m)}
          {nameOf(m) !== m.realName && <span className="va-note">{m.realName}</span>}
          {m.orgAdmin && <span className="va-end">组织管理员</span>}
        </button>
      ))}
    </div>
  );
}
function Invitations() {
  const { state: s, dispatch } = useUI();
  return (
    <div className="va-stack">
      <form
        className="va-stack"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          dispatch({
            type: "invite",
            expiresAt: new Date(String(data.get("expires"))).toISOString(),
            maxUses: Number(data.get("uses")) || null,
            note: String(data.get("note")),
          });
        }}
      >
        <label>
          有效期至
          <input
            type="date"
            required
            name="expires"
            defaultValue={new Date(Date.now() + 604800000).toISOString().slice(0, 10)}
          />
        </label>
        <label>
          使用次数
          <input type="number" min="1" name="uses" placeholder="不限" defaultValue="1" />
        </label>
        <input name="note" aria-label="备注" placeholder="备注（选填）" />
        <button type="submit" className="va-primary">
          生成邀请链接
        </button>
      </form>
      {[...s.invites].reverse().map((i) => (
        <section className="va-rule" key={i.id}>
          <div className="va-between">
            {i.note || i.code}
            <span className="va-note">
              {i.usedCount} / {i.maxUses ?? "不限"}
            </span>
          </div>
          {i.expired || i.revoked || i.maxUses === i.usedCount ? (
            <span className="va-note">
              {i.revoked ? "已撤销" : i.expired ? "已过期" : "已用尽"}
            </span>
          ) : (
            <div className="va-line">
              <input
                aria-label="邀请地址"
                readOnly
                onFocus={(e) => e.target.select()}
                value={location.origin + "/?variant=A&invite=" + i.code + "#prototype/day-zero"}
              />
              <button
                type="button"
                onClick={() => dispatch({ type: "revoke-invite", inviteId: i.id })}
              >
                撤销
              </button>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
function Account() {
  const { actor, state: s, dispatch } = useUI();
  return (
    <div className="va-stack">
      <section className="va-card va-stack">
        <div className="va-line">
          {actor && <Avatar id={actor.id} />}
          <Person id={s.actorId} />
          <span className="va-note">{actor?.bio}</span>
        </div>
        <div className="va-segment">
          {(["system", "light", "dark"] as const).map((theme, i) => (
            <button
              type="button"
              key={theme}
              aria-pressed={s.theme === theme}
              onClick={() => dispatch({ type: "theme", theme })}
            >
              {["跟随系统", "浅色", "深色"][i]}
            </button>
          ))}
        </div>
      </section>
      <section className="va-card va-stack">
        <h2>登录会话</h2>
        <div className="va-wrap va-sessions">
          <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "current" })}>
            退出当前设备
          </button>
          <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "all" })}>
            退出全部设备
          </button>
        </div>
      </section>
      <h2>我的帖子</h2>
      <Posts
        posts={s.posts.filter((p) => p.status === "live" && p.entries[0].authorId === s.actorId)}
      />
    </div>
  );
}
function target(item: Item) {
  return {
    targetId: item.id,
    targetKind: "parentId" in item ? ("folder" as const) : ("file" as const),
  };
}
function path(s: State, id: string | null) {
  const list: Snapshot<DriveFolder>[] = [];
  for (let f = s.folders.find((v) => v.id === id); f; ) {
    list.unshift(f);
    const parent: string | null = f.parentId;
    f = s.folders.find((v) => v.id === parent);
  }
  return list;
}
type Media = { assetKey?: AssetKey; mimeType: string; sizeBytes: number };
function preview(file: Media) {
  const asset = file.assetKey && assets[file.assetKey];
  return asset && asset.mimeType === file.mimeType && !("downloadOnly" in asset) ? asset : null;
}
// The fixture supplies page text rather than a PDF stream. Rasterize the same pages for download.
function pdfData(
  pages: (typeof assets)["pdf-book"]["pages"] | (typeof assets)["pdf-board"]["pages"],
) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " +
      pages.length +
      " /Kids [" +
      pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ") +
      "] >>",
  ];
  for (const page of pages) {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 1400;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Canvas unavailable");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 1000, 1400);
    ctx.fillStyle = "black";
    [page.heading, ...page.lines].forEach((text, i) => {
      ctx.font = i ? "32px sans-serif" : "bold 48px sans-serif";
      ctx.fillText(text, 70, 140 + i * 90);
    });
    const jpg = atob(canvas.toDataURL("image/jpeg").split(",")[1]);
    const id = objects.length + 1,
      command = "q 500 0 0 700 0 0 cm /I Do Q";
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources << /XObject << /I " +
        (id + 1) +
        " 0 R >> >> /Contents " +
        (id + 2) +
        " 0 R >>",
      "<< /Type /XObject /Subtype /Image /Width 1000 /Height 1400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
        jpg.length +
        " >>\nstream\n" +
        jpg +
        "\nendstream",
      `<< /Length ${command.length} >>\nstream\n${command}\nendstream`,
    );
  }
  let pdf = "%PDF-1.4\n",
    xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((obj, i) => {
    xref += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  return (
    "data:application/pdf;base64," +
    btoa(
      pdf +
        xref +
        "trailer\n<< /Root 1 0 R /Size " +
        (objects.length + 1) +
        " >>\nstartxref\n" +
        pdf.length +
        "\n%%EOF",
    )
  );
}
function Save({ file, name }: { file: Media; name: string }) {
  const data = preview(file);
  return (
    <button
      type="button"
      onClick={() => {
        const a = document.createElement("a");
        a.download = name;
        a.href = data
          ? "url" in data
            ? data.url
            : pdfData(data.pages)
          : "data:application/octet-stream;base64," +
            btoa(
              file.assetKey === "zip"
                ? `PK\x05\x06${"\0".repeat(18)}`
                : '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="42"/></svg>',
            );
        a.click();
      }}
      disabled={!file.assetKey}
    >
      <Download />
      下载{data ? "" : "示例"}
    </button>
  );
}

function MediaView({ file, name, lightbox }: { file: Media; name: string; lightbox?: boolean }) {
  const data = preview(file);
  const { open } = useUI();
  return (
    <div className="va-stack">
      {data ? (
        "url" in data ? (
          lightbox ? (
            <img className="va-lightbox" src={data.url} alt={name} />
          ) : (
            <button
              className="va-image"
              type="button"
              onClick={() => open({ kind: "预览", file, name })}
            >
              <img src={data.url} alt={name} />
            </button>
          )
        ) : (
          <iframe
            title={name}
            sandbox=""
            srcDoc={
              '<meta charset="utf-8"><style>body{background:#eef1f6;color:#111318;font:16px/26px system-ui,sans-serif}section{padding:8%;background:white;margin-bottom:12px;min-height:40vh}</style>' +
              data.pages
                .map(
                  (p) =>
                    "<section><strong>" +
                    p.heading +
                    "</strong>" +
                    p.lines.map((l) => "<p>" + l + "</p>").join("") +
                    "</section>",
                )
                .join("")
            }
          />
        )
      ) : (
        <p className="va-note">{file.assetKey ? "仅支持下载" : "未提供预览文件"}</p>
      )}
      <Save file={file} name={name} />
    </div>
  );
}
function Folders({ spaceId, exclude }: { spaceId: string; exclude?: string }) {
  const { state: s } = useUI();
  const skip = exclude ? treeIds(exclude, s) : new Set<string>();
  return (
    <>
      <option value="">根目录</option>
      {s.folders
        .filter((f) => f.spaceId === spaceId && f.status === "live" && !skip.has(f.id))
        .map((f) => (
          <option key={f.id} value={f.id}>
            {path(s, f.id)
              .map((v) => v.name)
              .join(" / ")}
          </option>
        ))}
    </>
  );
}
function Copy({ panel }: { panel: Extract<Panel, { kind: "复制到网盘" }> }) {
  const { state: s, finish } = useUI();
  const writable = s.spaces.filter((v) => canWriteSpace(v.id, s));
  const [spaceId, set] = useState(writable[0]?.id ?? "");
  return (
    <form
      className="va-stack"
      onSubmit={(e) => {
        e.preventDefault();
        const { postId, entryId, blockId } = panel;
        finish({
          type: "copy",
          postId,
          entryId,
          blockId,
          spaceId,
          folderId: String(new FormData(e.currentTarget).get("folder")) || null,
        });
      }}
    >
      <label>
        目标空间
        <select value={spaceId} onChange={(e) => set(e.target.value)}>
          {writable.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        目标文件夹
        <select key={spaceId} name="folder">
          <Folders spaceId={spaceId} />
        </select>
      </label>
      <button
        type="submit"
        className="va-primary"
        disabled={!writable.some((v) => v.id === spaceId)}
      >
        复制
      </button>
    </form>
  );
}
function Choices({ pick }: { pick: (key: AssetKey) => void }) {
  return (
    <div>
      {(Object.keys(assets) as AssetKey[]).map((key) => (
        <button type="button" className="va-choice" key={key} onClick={() => pick(key)}>
          <Paperclip />
          {assets[key].fileName}
        </button>
      ))}
    </div>
  );
}
function Upload({ folderId }: { folderId: string | null }) {
  const { space, state: s, dispatch, open } = useUI();
  const [before, set] = useState<number>();
  const latest = before !== undefined && s.files.length > before ? s.files.at(-1) : undefined;
  if (latest)
    return (
      <div className="va-stack">
        <strong>{latest.name}</strong>
        <button
          type="button"
          className="va-primary"
          onClick={() => open({ kind: "发新帖", share: latest.id })}
        >
          分享至帖子
        </button>
        <button type="button" onClick={() => open({ kind: "文件详情", id: latest.id })}>
          查看文件
        </button>
      </div>
    );
  return (
    <>
      {s.uploadStall && <p>上传已暂停</p>}
      <Choices
        pick={(assetKey) => {
          set(s.files.length);
          dispatch({ type: "upload", spaceId: space.id, folderId, assetKey });
        }}
      />
    </>
  );
}
function Details({ item }: { item: Item }) {
  const { space, state: s, manager, finish, open } = useUI();
  const folder = "parentId" in item;
  const parent = folder ? item.parentId : item.folderId;
  const mutable = !space.archived && (manager || item.createdBy === s.actorId);
  const blocked = folder && !canTrashFolderTree(item.id, s);
  return (
    <div className="va-stack">
      <h2>{item.name}</h2>
      <div className="va-note">
        <Person id={item.createdBy} /> · {date(item.createdAt)}
        {!folder && " · " + Math.ceil(item.sizeBytes / 1024) + " KB"}
      </div>
      {!folder && <MediaView file={item} name={item.name} />}
      {!space.archived && (
        <button
          type="button"
          className="va-primary"
          onClick={() => open({ kind: "发新帖", share: item.id })}
        >
          分享至帖子
        </button>
      )}
      {blocked && !mutable && !space.archived && (
        <p className="va-note">仅创建者或空间管理员可删除此文件夹。</p>
      )}
      {mutable && (
        <>
          <form
            className="va-line"
            onSubmit={(e) => {
              e.preventDefault();
              finish({
                type: "rename",
                ...target(item),
                name: String(new FormData(e.currentTarget).get("name")),
              });
            }}
          >
            <input aria-label="名称" name="name" defaultValue={item.name} required />
            <button type="submit">重命名</button>
          </form>
          <form
            className="va-line"
            onSubmit={(e) => {
              e.preventDefault();
              finish({
                type: "move",
                ...target(item),
                parentId: String(new FormData(e.currentTarget).get("parent")) || null,
              });
            }}
          >
            <select name="parent" aria-label="移动到" defaultValue={parent ?? ""}>
              <Folders spaceId={space.id} exclude={folder ? item.id : undefined} />
            </select>
            <button type="submit">移动</button>
          </form>
          {blocked && <p className="va-note">目录包含其他成员的内容，无法移入回收站。</p>}
          <button
            type="button"
            disabled={blocked}
            onClick={() => finish({ type: "trash", ...target(item) })}
          >
            移入回收站
          </button>
        </>
      )}
    </div>
  );
}
function Drive({ folderId }: { folderId: string | null }) {
  const { state: s, space, go, open } = useUI();
  const [grid, set] = useState(true);
  const enter = (folderId: string | null) => go({ tab: "网盘", spaceId: space.id, folderId });
  const items = [
    ...s.folders.filter((f) => f.parentId === folderId),
    ...s.files.filter((f) => f.folderId === folderId),
  ].filter((f) => f.spaceId === space.id && f.status === "live");
  const folders = items.filter((f) => "parentId" in f);
  const files = items.filter((f) => "folderId" in f);
  const details = (id: string) => open({ kind: "文件详情", id });
  return (
    <>
      <div className="va-between va-tools">
        <nav className="va-wrap">
          <button type="button" onClick={() => enter(null)}>
            网盘
          </button>
          {path(s, folderId).map((f) => (
            <button type="button" key={f.id} onClick={() => enter(f.id)}>
              <ChevronRight />
              {f.name}
            </button>
          ))}
        </nav>
        <div className="va-line">
          {!space.archived && (
            <button
              type="button"
              aria-label="新建文件夹"
              title="新建文件夹"
              onClick={() => open({ kind: "新建文件夹" })}
            >
              <FolderPlus />
            </button>
          )}
          <div className="va-segment">
            <button type="button" aria-label="网格" aria-pressed={grid} onClick={() => set(true)}>
              <LayoutGrid />
            </button>
            <button type="button" aria-label="列表" aria-pressed={!grid} onClick={() => set(false)}>
              <List />
            </button>
          </div>
        </div>
      </div>
      {folders.length > 0 && (
        <section className="va-section">
          <h2>文件夹</h2>
          <div className="va-grid">
            {folders.map((f) => {
              const count =
                s.files.filter((i) => i.folderId === f.id && i.status === "live").length +
                s.folders.filter((i) => i.parentId === f.id && i.status === "live").length;
              return (
                <div className="va-folder" key={f.id}>
                  <button type="button" onClick={() => enter(f.id)}>
                    <Folder />
                    <span>
                      {f.name}
                      <small>{count} 项</small>
                    </span>
                  </button>
                  <button type="button" aria-label={f.name + " 设置"} onClick={() => details(f.id)}>
                    <Ellipsis />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}
      {files.length > 0 && (
        <section className="va-section">
          <h2>文件</h2>
          <div className={grid ? "va-grid" : "va-list"}>
            {files.map((f) => {
              const data = preview(f);
              const image = data && "url" in data;
              return (
                <button
                  className={image ? "va-file va-photo" : "va-file"}
                  type="button"
                  key={f.id}
                  onClick={() => details(f.id)}
                >
                  {image ? <img alt="" src={data.url} /> : <FileText />}
                  <span>
                    {f.name}
                    <small>
                      {f.name.split(".").at(-1)?.toUpperCase()} · {Math.ceil(f.sizeBytes / 1024)} KB
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      {!items.length && (
        <div className="va-empty">
          文件夹为空
          {!space.archived && (
            <button type="button" onClick={() => open({ kind: "上传文件" })}>
              <Plus />
              上传文件
            </button>
          )}
        </div>
      )}
    </>
  );
}
function jump(id: string) {
  document.getElementById(`va-${id}`)?.scrollIntoView({ block: "start" });
}
function keyed<T>(items: T[], identity: (value: T) => string = JSON.stringify) {
  const counts = new Map<string, number>();
  return items.map((value) => {
    const key = identity(value);
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    return { value, key: key + ":" + n };
  });
}
function Prose({ segments, post }: { segments: Snapshot<InlineToken[]>; post: Thread }) {
  const source = segments
    .map((t, i) => (typeof t === "string" ? t : `[引用](#va-token-${i})`))
    .join("");
  function link(href: string, children: ReactNode) {
    const token = segments[Number(href.match(/^#va-token-(\d+)$/)?.[1])];
    if (token && typeof token !== "string") {
      if (token.kind === "mention") return <Person id={token.memberId} mention />;
      if (token.kind === "entry_ref") {
        const ref = post.entries.find((e) => e.id === token.entryId && e.status === "live");
        return ref ? (
          <button type="button" title="仅跳转，不参与归组或提醒" onClick={() => jump(ref.id)}>
            #{ref.seq}
          </button>
        ) : (
          "此内容不可用"
        );
      }
      href = token.href;
      children = token.label;
    }
    return /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      children
    );
  }
  const cells = (line: string) => line.trim().slice(1, -1).split("|");
  return (
    <>
      {keyed(source.split(/\n{2,}/)).map(({ value: chunk, key }) => {
        const lines = chunk.split("\n");
        if (lines[0].startsWith("|") && /^\|[ :|-]+\|$/.test(lines[1])) {
          return (
            <table key={key}>
              <thead>
                <tr>
                  {keyed(cells(lines[0])).map(({ value: cell, key }) => (
                    <th key={key}>{cell}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {keyed(lines.slice(2)).map(({ value: line, key }) => (
                  <tr key={key}>
                    {keyed(cells(line)).map(({ value: cell, key }) => (
                      <td key={key}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }
        return (
          <Markdown
            key={key}
            skipHtml
            components={{
              p: ({ children }) => <div className="va-paragraph">{children}</div>,
              img: () => null,
              a: ({ href, children }) => link(href ?? "", children),
            }}
          >
            {chunk}
          </Markdown>
        );
      })}
    </>
  );
}

function Content({ post, entry }: { post: Thread; entry: Row }) {
  const { state: s, open, go, dispatch, space, resolveReference } = useUI();
  return (
    <div className="va-prose">
      {entry.blocks.map((b) => {
        if (b.kind === "prose")
          return (
            <section key={b.id}>
              <Prose post={post} segments={b.segments} />
              {b.checklist?.map((i) => (
                <label className="va-line" key={i.id}>
                  <input
                    type="checkbox"
                    checked={i.checked}
                    disabled={post.locked || space.archived || entry.authorId !== s.actorId}
                    onChange={() =>
                      dispatch({ type: "check", postId: post.id, entryId: entry.id, itemId: i.id })
                    }
                  />
                  {i.text}
                </label>
              ))}
            </section>
          );
        if (b.kind === "reference") {
          const item = resolveReference(b);
          return item ? (
            <button
              type="button"
              key={b.id}
              className="va-chip"
              onClick={() => {
                const folder = "parentId" in item;
                go({
                  tab: "网盘",
                  spaceId: item.spaceId,
                  folderId: folder ? item.id : item.folderId,
                });
                if (!folder) open({ kind: "文件详情", id: item.id });
              }}
            >
              {"parentId" in item ? (
                <Folder />
              ) : item.mimeType === "image/png" ? (
                <ImageIcon />
              ) : (
                <FileText />
              )}
              <span>{item.name}</span>
            </button>
          ) : (
            <span key={b.id} className="va-chip va-note">
              <Ban /> 此内容不可用
            </span>
          );
        }
        const data = preview(b);
        const show = () => open({ kind: "预览", file: b, name: b.fileName });
        return (
          <figure className={data && "url" in data ? "va-picture" : "va-document"} key={b.id}>
            {data && "url" in data && (
              <button className="va-image" type="button" onClick={show}>
                <img src={data.url} alt={b.fileName} />
              </button>
            )}
            <figcaption title={b.fileName}>
              {!(data && "url" in data) && <FileText />}
              <span>{b.caption || b.fileName}</span>
            </figcaption>
            <div className="va-actions">
              {data && (
                <button type="button" onClick={show}>
                  预览
                </button>
              )}
              <Save file={b} name={b.fileName} />
              <button
                type="button"
                onClick={() =>
                  open({ kind: "复制到网盘", postId: post.id, entryId: entry.id, blockId: b.id })
                }
              >
                复制到网盘
              </button>
            </div>
          </figure>
        );
      })}
    </div>
  );
}
const symbols: ReactionSymbol[] = ["👍", "👀", "❤️", "🎉", "🤔"];

function Reading({ post }: { post: Thread }) {
  const { space, manager, state: s, open, dispatch } = useUI();
  const [mode, set] = useState<EntryOrderMode>("asc");
  const writable = !space.archived && !post.locked;
  return (
    <>
      {post.title && <h1>{post.title}</h1>}
      {post.locked && (
        <p className="va-callout">
          <LockKeyhole />
          帖子已锁定，可阅读和复制附件。
        </p>
      )}
      <div className="va-wrap va-order">
        <div className="va-segment">
          {(["asc", "desc", "smart"] as const).map((m, i) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => set(m)}>
              {["正序", "倒序", "智能归组"][i]}
            </button>
          ))}
        </div>
        <span className="va-note">回应不代表已读回执</span>
      </div>
      {buildOrderedEntries(post, mode).map(({ id, seq, entry: e, anchorId, placeholder }) =>
        e ? (
          <article key={id} className={anchorId ? "va-entry va-child" : "va-entry"} id={"va-" + id}>
            <div className="va-meta">
              <Avatar id={e.authorId} />
              <Person id={e.authorId} />
              <span>
                · #{seq} · {date(e.createdAt)}
                {e.editedAt && " · 已编辑"}
              </span>
              {e.replyToEntryId && (
                <span>回复 #{post.entries.find((r) => r.id === e.replyToEntryId)?.seq}</span>
              )}
            </div>
            <Content post={post} entry={e} />
            <div className="va-wrap va-responses">
              {symbols.map((symbol) => {
                const ids = e.reactions[symbol];
                return (
                  (writable || ids.length > 0) && (
                    <button
                      className="va-reaction"
                      type="button"
                      key={symbol}
                      disabled={!writable}
                      aria-pressed={ids.includes(s.actorId)}
                      onClick={() =>
                        dispatch({ type: "react", postId: post.id, entryId: id, symbol })
                      }
                    >
                      {symbol}
                      {ids.length || ""}
                    </button>
                  )
                );
              })}
              <button type="button" onClick={() => open({ kind: "回应", entryId: id })}>
                查看回应
              </button>
              {writable && (
                <button type="button" onClick={() => open({ kind: "回复", entryId: id })}>
                  回复
                </button>
              )}
              {writable && e.authorId === s.actorId && (
                <button type="button" onClick={() => open({ kind: "编辑", entryId: id })}>
                  编辑
                </button>
              )}
              {!space.archived && (manager || (writable && e.authorId === s.actorId)) && (
                <button
                  type="button"
                  onClick={() => dispatch({ type: "trash", postId: post.id, entryId: id })}
                >
                  移入回收站
                </button>
              )}
            </div>
          </article>
        ) : (
          <p key={id} className="va-callout" id={"va-" + id}>
            {placeholder}
          </p>
        ),
      )}
      {writable && (
        <button type="button" className="va-reply" onClick={() => open({ kind: "回复" })}>
          <span>写一条回复…</span>
          <strong>回复</strong>
        </button>
      )}
    </>
  );
}
type Draft = Extract<Panel, { kind: "发新帖" | "回复" | "编辑" }>;
function Composer({ draft, post }: { draft: Draft; post?: Thread }) {
  const { state: s, space, searchMembers, finish, resolveReference } = useUI();
  const editing =
    draft.kind === "编辑" ? post?.entries.find((e) => e.id === draft.entryId) : undefined;
  const share = [...s.files, ...s.folders].find((f) => f.id === draft.share);
  const [title, setTitle] = useState(editing?.seq === 1 ? (post?.title ?? "") : "");
  const [parent, setParent] = useState(draft.entryId ?? "");
  const [picker, pick] = useState("");
  const [query, search] = useState("");
  const [confirm, ask] = useState("");
  const [blocks, set] = useState<Block[]>(() => {
    const initial: Block[] = editing
      ? JSON.parse(JSON.stringify(editing.blocks))
      : share
        ? [reference(target(share).targetKind, share.id)]
        : [];
    if (!initial.some((b) => b.kind === "prose"))
      initial.unshift({ kind: "prose", id: crypto.randomUUID(), segments: [""] });
    return initial;
  });
  const live = post?.entries.filter((e) => e.status === "live") ?? [];
  const ready = blocks.filter(
    (b) =>
      b.kind !== "prose" ||
      b.checklist?.length ||
      b.segments.some((t) => typeof t !== "string" || t.trim()),
  );
  const stalled = s.uploadStall && blocks.some((b) => b.kind === "attachment");
  const invalid = blocks.some((b) =>
    b.kind === "reference"
      ? !resolveReference(b)
      : b.kind === "prose" &&
        b.segments.some(
          (t) =>
            typeof t !== "string" &&
            (t.kind === "entry_ref"
              ? !live.some((e) => e.id === t.entryId)
              : t.kind === "mention" &&
                !s.members.some((m) => m.id === t.memberId && m.status === "active")),
        ),
  );
  function tokenLabel(token: Exclude<InlineToken, string>) {
    if (token.kind === "link") return token.label;
    if (token.kind === "entry_ref") return "#" + live.find((e) => e.id === token.entryId)?.seq;
    const member = searchMembers("").find((m) => m.id === token.memberId);
    return member ? "@" + nameOf(member) : "此内容不可用";
  }
  function replace(block: Block) {
    set(blocks.map((b) => (b.id === block.id ? block : b)));
  }
  function append(block: Block) {
    set([...blocks, { ...block, id: crypto.randomUUID() }]);
    pick("");
  }
  function insert(token: InlineToken) {
    const b = blocks.find((b) => b.kind === "prose");
    if (b) replace({ ...b, segments: [...b.segments, token, ""] });
    pick("");
  }
  function publish() {
    if (post && editing)
      finish({
        type: "edit",
        postId: post.id,
        entryId: editing.id,
        title: title || null,
        blocks: ready,
      });
    else if (post)
      finish({ type: "reply", postId: post.id, replyToEntryId: parent || null, blocks: ready });
    else finish({ type: "create-post", spaceId: space.id, title: title || null, blocks: ready });
  }
  return (
    <div className="va-stack">
      {(!post || editing?.seq === 1) && (
        <input
          placeholder="标题（选填）"
          aria-label="标题"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {post && !editing && (
        <select aria-label="回复对象" value={parent} onChange={(e) => setParent(e.target.value)}>
          <option value="">回复整个帖子</option>
          {live.map((e) => (
            <option key={e.id} value={e.id}>
              回复 #{e.seq}
            </option>
          ))}
        </select>
      )}
      {blocks.map((b) =>
        b.kind === "prose" ? (
          <div key={b.id} className="va-stack">
            {keyed(b.segments, (segment) =>
              typeof segment === "string" ? "text" : JSON.stringify(segment),
            ).map(({ value: t, key }, i) =>
              typeof t === "string" ? (
                <textarea
                  key={key}
                  aria-label={i ? "继续输入" : "正文"}
                  rows={i ? 2 : 5}
                  placeholder={i ? "继续输入" : "写下正文，支持 Markdown"}
                  value={t}
                  onChange={(e) =>
                    replace({
                      ...b,
                      segments: b.segments.map((v, j) => (i === j ? e.target.value : v)),
                    })
                  }
                />
              ) : (
                <button
                  type="button"
                  key={key}
                  onClick={() => replace({ ...b, segments: b.segments.filter((_, j) => j !== i) })}
                >
                  {tokenLabel(t)}
                  <X />
                </button>
              ),
            )}
            {b.checklist?.map((item) => (
              <div key={item.id} className="va-line">
                <input
                  value={item.text}
                  aria-label="清单项"
                  onChange={(e) =>
                    replace({
                      ...b,
                      checklist: b.checklist?.map((v) =>
                        v.id === item.id ? { ...v, text: e.target.value } : v,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  aria-label="移除清单项"
                  onClick={() =>
                    replace({ ...b, checklist: b.checklist?.filter((v) => v.id !== item.id) })
                  }
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="va-between" key={b.id}>
            {b.kind === "attachment" ? b.fileName : (resolveReference(b)?.name ?? "此内容不可用")}
            <button
              type="button"
              onClick={() => {
                if (b.kind === "reference" && confirm !== b.id) {
                  ask(b.id);
                  return;
                }
                set(blocks.filter((v) => v.id !== b.id));
                ask("");
              }}
            >
              {confirm === b.id ? "确认移除" : "移除"}
            </button>
          </div>
        ),
      )}
      <div className="va-wrap">
        {["提及", "链接", "清单", "附件", "引用网盘", ...(post ? ["引用楼层"] : [])].map(
          (label) => (
            <button
              key={label}
              type="button"
              aria-pressed={picker === label}
              onClick={() => {
                search("");
                if (label === "清单") {
                  const b = blocks.find((b) => b.kind === "prose");
                  if (b)
                    replace({
                      ...b,
                      checklist: [
                        ...(b.checklist ?? []),
                        { id: crypto.randomUUID(), text: "", checked: false },
                      ],
                    });
                  pick("");
                  return;
                }
                pick(picker === label ? "" : label);
              }}
            >
              {label === "提及" ? (
                "@"
              ) : label === "链接" ? (
                <Link2 />
              ) : label === "引用楼层" ? (
                <Hash />
              ) : label === "附件" ? (
                <Paperclip />
              ) : null}
              {label}
            </button>
          ),
        )}
      </div>
      {picker === "附件" && (
        <Choices
          pick={(assetKey) => {
            const { fileName, mimeType, sizeBytes } = assets[assetKey];
            append({ kind: "attachment", id: assetKey, fileName, mimeType, sizeBytes, assetKey });
          }}
        />
      )}
      {picker === "提及" && (
        <div>
          <input
            type="search"
            aria-label="搜索成员"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {searchMembers(query).map((m) => (
            <button
              className="va-choice"
              type="button"
              key={m.id}
              onClick={() => insert({ kind: "mention", memberId: m.id })}
            >
              {fullName(m)}
            </button>
          ))}
        </div>
      )}
      {picker === "引用楼层" && (
        <div className="va-wrap">
          {live.map((e) => (
            <button
              type="button"
              key={e.id}
              onClick={() => insert({ kind: "entry_ref", entryId: e.id })}
            >
              #{e.seq}
            </button>
          ))}
        </div>
      )}
      {picker === "链接" && (
        <form
          className="va-stack"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const href = String(data.get("href"));
            insert({ kind: "link", href, label: String(data.get("label")) || href });
          }}
        >
          <input name="href" type="url" placeholder="https://" pattern="https?://.+" required />
          <input name="label" placeholder="链接文字" />
          <button type="submit">插入链接</button>
        </form>
      )}
      {picker === "引用网盘" && (
        <div>
          {[...s.folders, ...s.files]
            .filter((f) => f.status === "live")
            .map((f) => (
              <button
                type="button"
                className="va-choice"
                key={f.id}
                onClick={() => append(reference(target(f).targetKind, f.id))}
              >
                {s.spaces.find((v) => v.id === f.spaceId)?.name} / {f.name}
              </button>
            ))}
        </div>
      )}
      {stalled && <p>上传已暂停。恢复上传或移除附件后再发布。</p>}
      {invalid && <p>请移除不可用的引用或提及。</p>}
      <button
        type="button"
        className="va-primary"
        disabled={
          !ready.length ||
          stalled ||
          invalid ||
          !!confirm ||
          ready.some((b) => b.kind === "prose" && b.checklist?.some((i) => !i.text.trim()))
        }
        onClick={publish}
      >
        {editing ? "保存" : "发布"}
      </button>
    </div>
  );
}

function Trash() {
  const { state: s, space, manager, dispatch, open } = useUI();
  const rows: { id: string; label: string; restore: Action; purge: Action }[] = [];
  for (const p of s.posts.filter((p) => p.spaceId === space.id)) {
    const postId = p.id;
    if (p.status === "trashed") {
      rows.push({
        id: p.id,
        label: heading(p),
        restore: { type: "restore", postId },
        purge: { type: "purge", postId },
      });
      continue;
    }
    for (const e of p.entries) {
      // The projection masks both purged and trashed entries. The fixture's #6 was purged before notice history began.
      if (e.status === "live" || e.id === "p-c1-e6") continue;
      const notice = s.notices.find((n) => n.targetId === e.id);
      if (notice?.action === "purge" || (!manager && notice?.actorId !== s.actorId)) continue;
      const entryId = e.id;
      rows.push({
        id: e.id,
        label: heading(p) + " · #" + e.seq,
        restore: { type: "restore", postId, entryId },
        purge: { type: "purge", postId, entryId },
      });
    }
  }
  for (const f of [...s.files, ...s.folders])
    if (f.spaceId === space.id && f.status === "trashed")
      rows.push({
        id: f.id,
        label: f.name,
        restore: { type: "restore", ...target(f) },
        purge: { type: "purge", ...target(f) },
      });
  return (
    <>
      <h2>回收站</h2>
      {!rows.length && <p className="va-note">回收站为空</p>}
      {rows.map((r) => (
        <div className="va-rule" key={r.id}>
          {r.label}
          <div className="va-line">
            <button type="button" onClick={() => dispatch(r.restore)}>
              恢复
            </button>
            {manager && (
              <button type="button" onClick={() => open({ kind: "确认永久清除", action: r.purge })}>
                永久清除
              </button>
            )}
          </div>
        </div>
      ))}
    </>
  );
}
function Governance() {
  const { state: s, space: v, manager, dispatch, searchMembers, finish } = useUI();
  const [roles, set] = useState<Record<string, string>>({});
  const [convert, show] = useState(false);
  const members = searchMembers("");
  const role = (id: string) => roles[id] ?? (v.managerIds.includes(id) ? "manager" : "remove");
  const memberIds = members.filter((m) => role(m.id) !== "remove").map((m) => m.id);
  const managerIds = memberIds.filter((id) => role(id) === "manager");
  const contributors = new Set([
    ...s.posts.filter((p) => p.spaceId === v.id).flatMap((p) => p.entries.map((e) => e.authorId)),
    ...[...s.files, ...s.folders].filter((f) => f.spaceId === v.id).map((f) => f.createdBy),
  ]);
  const excluded = members.filter((m) => contributors.has(m.id) && !memberIds.includes(m.id));
  const priv = v.visibility === "private";
  return (
    <div className="va-stack">
      <h2>
        {v.name} · {priv ? "私密" : "开放"}
      </h2>
      {manager && !v.isCommons && (
        <button
          type="button"
          onClick={() => finish({ type: v.archived ? "unarchive" : "archive", spaceId: v.id })}
        >
          {v.archived ? "取消归档" : "归档空间"}
        </button>
      )}
      {manager && (
        <>
          {!v.archived &&
            !v.isCommons &&
            (priv ? (
              <>
                <button type="button" disabled>
                  转为开放
                </button>
                <p className="va-note">请先归档，再新建开放空间，手动复制需要公开的文件。</p>
              </>
            ) : (
              <button type="button" onClick={() => show(!convert)}>
                {convert ? "取消转换" : "转为私密"}
              </button>
            ))}
          <h2>{convert ? "选择成员和管理员" : priv ? "管理成员" : "空间管理员"}</h2>
          {members
            .filter((m) => !v.archived || !priv || v.memberIds.includes(m.id))
            .map((m) => (
              <label key={m.id} className="va-between">
                {fullName(m)}
                <select
                  value={
                    convert
                      ? role(m.id)
                      : v.managerIds.includes(m.id)
                        ? "manager"
                        : v.memberIds.includes(m.id)
                          ? "member"
                          : "remove"
                  }
                  onChange={(e) => {
                    const value = e.target.value;
                    if (convert) set({ ...roles, [m.id]: value });
                    else if (value === "member" || value === "manager" || value === "remove")
                      dispatch({ type: "membership", spaceId: v.id, memberId: m.id, role: value });
                  }}
                >
                  <option value="remove">
                    {convert
                      ? "不加入"
                      : priv
                        ? v.memberIds.includes(m.id)
                          ? "移除"
                          : "未加入"
                        : "普通成员"}
                  </option>
                  {(priv || convert) && (
                    <option value="member" disabled={v.archived}>
                      {!convert && !v.memberIds.includes(m.id) ? "添加成员" : "成员"}
                    </option>
                  )}
                  <option value="manager">管理员</option>
                </select>
              </label>
            ))}
          {convert && (
            <>
              {!!excluded.length && (
                <p className="va-callout">
                  以下贡献者将失去访问权限：{excluded.map(fullName).join("、")}。
                </p>
              )}
              {!managerIds.length && <p>至少选择一名管理员。</p>}
              <button
                className="va-primary"
                type="button"
                disabled={!managerIds.length}
                onClick={() =>
                  finish({
                    type: "visibility",
                    spaceId: v.id,
                    visibility: "private",
                    memberIds,
                    managerIds,
                  })
                }
              >
                确认转为私密
              </button>
            </>
          )}
        </>
      )}
      {!v.archived && <Trash />}
    </div>
  );
}

function PanelBody({
  panel,
  post,
  folderId,
}: {
  panel: Panel;
  post?: Thread;
  folderId: string | null;
}) {
  const { state: s, space, manager, dispatch, finish, open } = useUI();
  switch (panel.kind) {
    case "切换空间":
      return <Spaces all={false} />;
    case "管理":
      return <Governance key={space.id + space.visibility + space.archived} />;
    case "邀请链接":
      return <Invitations />;
    case "成员资料": {
      const m = s.members.find((m) => m.id === panel.id);
      return (
        m && (
          <div className="va-stack">
            <h2>{nameOf(m)}</h2>
            <p>真实姓名：{m.realName}</p>
            <p>{m.bio}</p>
            {m.status === "deactivated" ? (
              <p>已停用</p>
            ) : (
              s.members.find((a) => a.id === s.actorId)?.orgAdmin &&
              s.actorId !== m.id && (
                <button
                  type="button"
                  onClick={() => dispatch({ type: "deactivate", memberId: m.id })}
                >
                  停用成员
                </button>
              )
            )}
          </div>
        )
      );
    }
    case "确认永久清除":
      return (
        <div className="va-stack">
          <p>清除后无法恢复。</p>
          <button type="button" onClick={() => finish(panel.action)}>
            永久清除
          </button>
        </div>
      );
    case "上传文件":
      return <Upload folderId={folderId} />;
    case "新建文件夹":
      return (
        <form
          className="va-stack"
          onSubmit={(e) => {
            e.preventDefault();
            finish({
              type: "create-folder",
              parentId: folderId,
              spaceId: space.id,
              name: String(new FormData(e.currentTarget).get("name")),
            });
          }}
        >
          <input required name="name" placeholder="文件夹名称" />
          <button type="submit" className="va-primary">
            新建
          </button>
        </form>
      );
    case "文件详情": {
      const item = [...s.files, ...s.folders].find(
        (f) => f.id === panel.id && f.status === "live" && f.spaceId === space.id,
      );
      return item ? <Details item={item} /> : <>此内容不可用</>;
    }
    case "预览":
      return <MediaView lightbox file={panel.file} name={panel.name} />;
    case "复制到网盘":
      return <Copy panel={panel} />;
    case "发新帖":
    case "回复":
    case "编辑":
      return <Composer draft={panel} post={panel.kind === "发新帖" ? undefined : post} />;
    case "回应": {
      const entry = post?.entries.find((e) => e.id === panel.entryId);
      return (
        <div className="va-stack">
          <p className="va-note">回应不代表已读回执</p>
          {entry &&
            symbols.map((symbol) => (
              <div className="va-wrap" key={symbol}>
                {symbol}
                {entry.reactions[symbol].map((id) => (
                  <Person id={id} key={id} />
                ))}
              </div>
            ))}
        </div>
      );
    }
    case "帖子设置":
      return (
        post && (
          <div className="va-stack">
            {manager && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    finish({ type: post.pinnedAt != null ? "unpin" : "pin", postId: post.id })
                  }
                >
                  {post.pinnedAt != null ? "取消置顶" : "置顶"}
                </button>
                <button
                  type="button"
                  onClick={() => finish({ type: post.locked ? "unlock" : "lock", postId: post.id })}
                >
                  {post.locked ? "解锁" : "锁定"}
                </button>
              </>
            )}
            <button type="button" onClick={() => finish({ type: "trash", postId: post.id })}>
              移入回收站
            </button>
            <button type="button" onClick={() => open({ kind: "管理" })}>
              管理回收站
            </button>
          </div>
        )
      );
  }
}
function Layer({ panel, children }: { panel: Panel; children: ReactNode }) {
  const { open } = useUI();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const trigger = document.activeElement;
    dialog.show();
    dialog.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, []);

  const title = panel.kind === "预览" ? panel.name : panel.kind;
  return (
    <div className="va-shade">
      <button
        type="button"
        className="va-dismiss"
        aria-label="关闭面板"
        tabIndex={-1}
        onClick={() => open(null)}
      />
      <dialog
        className="va-sheet"
        data-kind={panel.kind}
        aria-label={title}
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === "Escape") open(null);
        }}
      >
        <header className="va-between">
          <h2>{title}</h2>
          <button type="button" aria-label="关闭" onClick={() => open(null)}>
            <X />
          </button>
        </header>
        {children}
      </dialog>
    </div>
  );
}

function TopBar() {
  const { state: s, space, open, showPage, actor, catchUp } = useUI();
  if (!actor) return null;
  const unread = catchUp.length > 0 && <span className="va-count">{catchUp.length}</span>;

  return (
    <header className="va-bar">
      <div className="va-frame va-between">
        <div className="va-wide va-brand">
          <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
            <path d="M2 10 15 3v7L8 14v14l-6-3zm15-7 13 7v15l-6 3V14l-7-4zM10 16l6-3 6 3v13l-6-3-6 3z" />
          </svg>
          {s.organization.productName}
          <span>/</span>
          <span>{space.name}</span>
        </div>
        <button
          className="va-phone va-picker"
          type="button"
          onClick={() => open({ kind: "切换空间" })}
        >
          <span>{space.name}</span>
          <ChevronDown />
        </button>
        <nav className="va-line va-utilities">
          <button
            type="button"
            className="va-bell"
            aria-label="动态"
            onClick={() => showPage("动态")}
          >
            <Bell />
            <span className="va-wide">动态</span>
            {unread}
          </button>
          <button type="button" aria-label="成员" onClick={() => showPage("成员")}>
            <Users />
            <span className="va-wide">成员</span>
          </button>
          <button type="button" aria-label="个人" onClick={() => showPage("个人")}>
            <span className="va-avatar" data-member={actor.id}>
              {initial(actor)}
            </span>
            <span className="va-wide">{nameOf(actor)}</span>
          </button>
        </nav>
      </div>
    </header>
  );
}
function Workspace({ route, post }: { route: Route; post?: Thread }) {
  const { state: s, space, open, go, manager } = useUI();
  const { tab, page } = route;
  const members = s.members.filter(
    (m) => m.status === "active" && (space.visibility === "open" || space.memberIds.includes(m.id)),
  );
  const visit = (tab: Tab) => go({ spaceId: route.spaceId, tab });
  const create = !space.archived && tab !== "管理" && (
    <button
      type="button"
      className="va-primary va-end"
      onClick={() => open({ kind: tab === "帖子" ? "发新帖" : "上传文件" })}
    >
      <Plus />
      {tab === "帖子" ? (
        "发新帖"
      ) : (
        <>
          上传<span className="va-wide">文件</span>
        </>
      )}
    </button>
  );
  const tabs = (
    <nav className="va-segment va-tabs">
      {(["帖子", "网盘", "管理"] as const).map((t) => (
        <button type="button" key={t} aria-current={t === tab} onClick={() => visit(t)}>
          {t}
        </button>
      ))}
    </nav>
  );

  return (
    <main className="va-work" data-kind={page}>
      {page || post ? (
        <div className="va-between va-return">
          <button type="button" onClick={() => visit(page ? tab : "帖子")}>
            <ArrowLeft />
            返回 <span>{space.name}</span>
          </button>
          {!page &&
            post &&
            !space.archived &&
            (manager || post.entries.every((e) => e.authorId === s.actorId)) && (
              <button
                type="button"
                aria-label="帖子设置"
                onClick={() => open({ kind: "帖子设置" })}
              >
                <Ellipsis />
              </button>
            )}
        </div>
      ) : (
        <>
          <header className="va-wide va-room va-between">
            <div>
              <h1>{space.name}</h1>
              <p>
                {space.isCommons
                  ? "大家共同的日常客厅与公开同步处"
                  : space.visibility === "private"
                    ? "私密空间，仅空间成员可见"
                    : "开放空间，所有成员均可查看"}
              </p>
            </div>
            <div className="va-line va-people">
              <div aria-hidden="true">
                {members.slice(0, 5).map((m) => (
                  <span key={m.id} className="va-avatar" data-member={m.id}>
                    {initial(m)}
                  </span>
                ))}
              </div>
              {members.length} 位活跃成员
            </div>
          </header>
          <div className="va-between va-subbar">
            {tabs}
            {create}
          </div>
        </>
      )}
      {page ? (
        <>
          <h1>{page}</h1>
          <PageContent page={page} />
        </>
      ) : (
        <>
          {space.archived && <p className="va-callout">空间已归档，仅供阅读。</p>}
          {post ? (
            <Reading key={post.id} post={post} />
          ) : tab === "帖子" ? (
            <Posts posts={s.posts.filter((p) => p.spaceId === space.id && p.status === "live")} />
          ) : tab === "网盘" ? (
            <Drive folderId={route.folderId ?? null} />
          ) : (
            <Governance key={space.id + space.visibility + space.archived} />
          )}
        </>
      )}
    </main>
  );
}
function PageContent({ page }: { page: Page }) {
  switch (page) {
    case "个人":
      return <Account />;
    case "动态":
      return <Activity />;
    case "成员":
      return <Directory />;
    case "全部空间":
      return <Spaces all />;
  }
}
function Canvas({ ctrl }: { ctrl: PrototypeController }) {
  const { state: s, dispatch, actor } = ctrl;
  const scroll = useRef<HTMLDivElement>(null);
  const commons = s.spaces.find((v) => v.isCommons);
  const [route, setRoute] = useState<Route>({ spaceId: commons?.id ?? "", tab: "帖子" });
  const [panel, open] = useState<Panel | null>(null);
  const current = s.spaces.find((v) => v.id === route.spaceId);
  const space = current ?? commons;
  const post = s.posts.find(
    (p) => p.id === route.postId && p.status === "live" && p.spaceId === space?.id,
  );
  useLayoutEffect(() => {
    if (!current || (route.postId && !post)) {
      open(null);
      setRoute({ spaceId: current?.id ?? commons?.id ?? "", tab: "帖子" });
    }
  }, [current, commons, post, route.postId]);
  useLayoutEffect(() => {
    if (route.anchor) jump(route.anchor);
    else scroll.current?.scrollTo(0, 0);
  }, [route]);
  if (!actor || !space) return null;
  const manager = canManageSpace(space.id, s);
  function go(r: Route) {
    open(null);
    setRoute(r);
  }
  function finish(action: Action) {
    dispatch(action);
    open(null);
  }
  const { tab } = route;
  const showPage = (page: Page) => go({ spaceId: space.id, tab, page });
  return (
    <Context.Provider value={{ ...ctrl, space, manager, go, showPage, open, finish }}>
      <div className="va-page" inert={!!panel}>
        <TopBar />
        <div className="va-scroll" ref={scroll}>
          <div className="va-frame va-layout">
            <nav className="va-sidebar" aria-label="日常空间">
              <Spaces all={false} />
            </nav>
            <Workspace route={route} post={post} />
          </div>
        </div>
      </div>
      {panel && current && (
        <Layer panel={panel} key={panel.kind}>
          <PanelBody panel={panel} post={post} folderId={route.folderId ?? null} />
        </Layer>
      )}
    </Context.Provider>
  );
}
export function VariantA({ ctrl }: { ctrl: PrototypeController }) {
  return (
    <div className="va-root">
      {ctrl.state.actorMode === "invite-preview" ? (
        <Invite key={ctrl.state.activeInviteCode} ctrl={ctrl} />
      ) : (
        <Canvas ctrl={ctrl} />
      )}
      {ctrl.state.actorMode === "member" && ctrl.state.toast && (
        <output className="va-toast">{ctrl.state.toast}</output>
      )}
    </div>
  );
}
