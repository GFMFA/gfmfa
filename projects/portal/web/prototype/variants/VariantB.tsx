import {
  ArrowLeft,
  Ban,
  Bell,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileText,
  Folder,
  Grid2X2,
  Hash,
  ImageIcon,
  LockKeyhole,
  Paperclip,
  PenLine,
  Pin,
  Plus,
  SmilePlus,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import Markdown from "react-markdown";
import { type AssetKey, assets } from "../assets.ts";
import { displayMemberName as name } from "../store.ts";
import {
  type Action,
  type AttachmentBlock,
  type Block,
  buildOrderedEntries,
  canCopyAttachment,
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
  type ReferenceBlock,
  reactions,
  reference,
  type Snapshot,
  type State,
  treeIds,
} from "../types.ts";
import "./variant-b.css";

type Story = Snapshot<Post>;
type Line = Snapshot<Entry>;
type Item = Snapshot<DriveFile | DriveFolder>;
type Page = "帖子" | "网盘" | "阅读" | "成员" | "个人" | "管理" | "动态" | "全部空间";
type Route = {
  page: Page;
  spaceId: string;
  postId?: string;
  folderId?: string | null;
  anchor?: string;
};
type Source = { postId: string; entryId: string; blockId: string };
type Panel =
  | "切换空间"
  | "上传文件"
  | "新建文件夹"
  | "邀请成员"
  | "新建空间"
  | { kind: "资料"; id: string }
  | { kind: "查看"; ref: ReferenceBlock }
  | { kind: "附件"; source: Source }
  | { kind: "撰写"; edit?: string; reply?: string; share?: ReferenceBlock }
  | null;
type Props = { ctrl: PrototypeController };
const date = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};
const person = (s: State, id: string) => s.members.find((m) => m.id === id);
function by(s: State, id: string) {
  const m = person(s, id);
  return m ? name(m) : "此内容不可用";
}
function headline(p: Story, s: State) {
  const b = p.entries[0]?.blocks[0];
  if (p.title) return p.title;
  if (b?.kind === "attachment") return b.fileName;
  if (b?.kind === "reference") return "网盘引用";
  return (
    b?.segments
      .map((t) =>
        typeof t === "string"
          ? t
          : t.kind === "mention"
            ? `@${by(s, t.memberId)}`
            : t.kind === "link"
              ? t.label
              : "引用",
      )
      .join("")
      .split("\n")[0]
      .replace(/^#+ /, "")
      .slice(0, 90) || "此内容不可用"
  );
}
function asRef(item: Item) {
  return reference("parentId" in item ? "folder" : "file", item.id);
}
function usePaper(ctrl: PrototypeController) {
  const { state: s, dispatch } = ctrl;
  const home = s.spaces.find((v) => v.isCommons) ?? s.spaces[0];
  const [route, setRoute] = useState<Route>({ page: "帖子", spaceId: home.id });
  const [panel, show] = useState<Panel>(null);
  const space = s.spaces.find((v) => v.id === route.spaceId) ?? home;
  const post = s.posts.find(
    (p) => p.spaceId === space.id && p.id === route.postId && p.status === "live",
  );
  const page = route.page === "阅读" && !post ? "帖子" : route.page;
  const folderId =
    s.folders.find((f) => f.spaceId === space.id && f.id === route.folderId && f.status === "live")
      ?.id ?? null;
  const manager = canManageSpace(space.id, s);
  const writable = canWriteSpace(space.id, s);
  function go(page: Page, spaceId = space.id, extra: Partial<Route> = {}) {
    show(null);
    setRoute({ page, spaceId, ...extra });
  }
  function read(p: Story, anchor?: string) {
    go("阅读", p.spaceId, { postId: p.id, anchor });
  }
  useLayoutEffect(() => {
    if (route.anchor) document.getElementById(route.anchor)?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [route]);
  useLayoutEffect(() => {
    if (space.id !== route.spaceId || s.toast === "已重置。") {
      show(null);
      setRoute({ page: "帖子", spaceId: home.id });
    }
  }, [space.id, route.spaceId, s.toast, home.id]);
  return {
    ctrl,
    s,
    dispatch,
    space,
    post,
    page,
    folderId,
    manager,
    writable,
    panel,
    show,
    go,
    read,
  };
}
const Paper = createContext<ReturnType<typeof usePaper> | null>(null);
function useDesk() {
  const d = useContext(Paper);
  if (!d) throw Error("Missing paper");
  return d;
}
export function VariantB({ ctrl }: Props) {
  const code = new URL(location.href).searchParams.get("invite");
  const preview = ctrl.state.actorMode === "invite-preview";
  useLayoutEffect(() => {
    if (!code) return;
    const url = new URL(location.href);
    url.searchParams.delete("invite");
    history.replaceState(history.state, "", url);
    ctrl.dispatch({ type: "select-invite", code });
    if (!preview) ctrl.dispatch({ type: "invite-preview" });
  }, [code, preview, ctrl.dispatch]);
  return (
    <div className="vb-root">
      {preview ? (
        <Invite key={ctrl.state.activeInviteCode} ctrl={ctrl} />
      ) : (
        !code && <Workspace ctrl={ctrl} />
      )}
    </div>
  );
}
function Invite({ ctrl }: Props) {
  const invite = ctrl.state.invitePreviews.find((i) => i.code === ctrl.state.activeInviteCode);
  const [email, setEmail] = useState("");
  const [next, setNext] = useState(false);
  const invalid = {
    expired: "邀请链接已过期",
    revoked: "邀请链接已撤销",
    exhausted: "邀请链接的使用次数已用尽",
  };
  return (
    <main className="vb-invite">
      <svg
        className="vb-portal"
        aria-hidden="true"
        viewBox="0 0 40 40"
        fill="none"
        stroke="currentColor"
      >
        <path d="M5 34V6h25v28M1 34h38M12 34V12l11-3v25M30 16h6v18" />
        <circle cx="19" cy="22" r="1.5" fill="currentColor" />
      </svg>
      <h1>验证邮箱，进入私密协作空间</h1>
      {invite?.status !== "valid" ? (
        <div role="status" className="vb-note">
          <strong>{invite ? invalid[invite.status] : "邀请链接无效"}</strong>
          <p>请联系邀请人，获取新的邀请链接。</p>
        </div>
      ) : (
        <>
          <div className="vb-steps">
            <span aria-current={!next ? "step" : undefined}>01 验证邮箱</span> ·
            <span aria-current={next ? "step" : undefined}>02 设置姓名</span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!next) return setNext(true);
              const data = new FormData(e.currentTarget);
              ctrl.dispatch({
                type: "redeem-invite",
                code: invite.code,
                email,
                realName: String(data.get("real")),
                displayName: String(data.get("display")),
              });
            }}
          >
            {next ? (
              <>
                <p>{email}</p>
                <label>
                  真实姓名
                  <input required pattern=".*\S.*" name="real" />
                </label>
                <label>
                  显示名（选填）
                  <input name="display" />
                </label>
                <button type="submit" className="vb-primary">
                  激活账号
                </button>
              </>
            ) : (
              <>
                <label>
                  邮箱
                  <input
                    required
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <button type="submit" className="vb-primary">
                  验证并继续
                </button>
              </>
            )}
          </form>
          <p className="vb-meta">打开邀请链接不会消耗名额，完成激活后才计次。</p>
        </>
      )}
    </main>
  );
}
function TopBar({ back }: { back: ReactNode }) {
  const { s, ctrl, page, space, show, go } = useDesk();
  const count = ctrl.catchUp.length;
  return (
    <header className="vb-bar">
      <div className="vb-inner">
        <div className="vb-brand vb-wide">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 0 24 7 12 14 0 7zM0 11l10 6v7L0 18zm24 0-10 6v7l10-6z" />
          </svg>
          <strong>{s.organization.productName}</strong>
          <span>/</span>
          <span>{space.name}</span>
        </div>
        <div className="vb-mobile">
          {back || (
            <button type="button" onClick={() => show("切换空间")}>
              <span>{space.name}</span>
              <ChevronDown />
            </button>
          )}
        </div>
        <div className="vb-tools">
          <button
            type="button"
            aria-label={`动态，${count} 条未读`}
            aria-current={page === "动态"}
            onClick={() => go("动态")}
          >
            <Bell />
            <span className="vb-wide">动态</span>
            {count > 0 && <b>{count}</b>}
          </button>
          <button
            type="button"
            aria-label="成员"
            aria-current={page === "成员"}
            onClick={() => go("成员")}
          >
            <Users />
            <span className="vb-wide">成员</span>
          </button>
          <button
            type="button"
            className="vb-me"
            aria-label="个人"
            aria-current={page === "个人"}
            title={by(s, s.actorId)}
            onClick={() => go("个人")}
          >
            <Avatar id={s.actorId} />
            <span className="vb-wide">{by(s, s.actorId)}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
function SpaceTabs() {
  const { page, go, writable, show } = useDesk();
  const drive = page === "网盘";
  const canCompose = writable && (drive || page === "帖子");
  const compose = () => show(drive ? "上传文件" : { kind: "撰写" });
  return (
    <nav className="vb-tabs" aria-label="空间内容">
      <div className="vb-switch">
        {(["帖子", "网盘", "管理"] as const).map((t) => (
          <button key={t} type="button" aria-current={page === t} onClick={() => go(t)}>
            {t}
          </button>
        ))}
      </div>
      {canCompose && (
        <button className="vb-primary vb-cta" type="button" onClick={compose}>
          {drive ? <Upload /> : <Plus />}
          {drive ? "上传文件" : "发新帖"}
        </button>
      )}
    </nav>
  );
}
function Workspace({ ctrl }: Props) {
  const desk = usePaper(ctrl);
  const { s, page, space, post, panel, show, writable, go } = desk;
  const reading = page === "阅读";
  const drive = page === "网盘";
  const local = drive || page === "帖子" || page === "管理";
  const compose = () => show({ kind: "撰写" });
  const posts = s.posts.filter((p) => p.spaceId === space.id && p.status === "live");
  const authors = new Set(
    posts.flatMap((p) => p.entries.filter((e) => e.status === "live").map((e) => e.authorId)),
  );
  const active = s.members.filter((m) => m.status === "active" && authors.has(m.id));
  const back = !local && (
    <button type="button" onClick={() => go("帖子")}>
      <ArrowLeft /> 返回 <span>{space.name}</span>
    </button>
  );
  return (
    <Paper.Provider value={desk}>
      <TopBar back={back} />
      <div className="vb-layout">
        <aside className="vb-wide">
          <Spaces />
        </aside>
        <main className="vb-page" data-page={page}>
          {local ? (
            <>
              <div className="vb-wide vb-heading">
                <h1>{space.name}</h1>
                <div className="vb-meta">
                  {posts.length} 篇帖子 · {active.length} 位活跃成员
                  <span className="vb-cluster">
                    {active.slice(0, 5).map((m) => (
                      <Avatar key={m.id} id={m.id} />
                    ))}
                  </span>
                </div>
              </div>
              <SpaceTabs />
            </>
          ) : (
            <>
              <div className="vb-wide vb-trail">{back}</div>
              {!reading && <h1>{page}</h1>}
            </>
          )}
          {(local || reading) && space.archived && (
            <p className="vb-note">空间已归档，仅供阅读。</p>
          )}
          {page === "帖子" && <Posts posts={posts} />}
          {page === "动态" && <Activity />}
          {page === "全部空间" && <Directory />}
          {reading && post && <Reader key={post.id} post={post} />}
          {drive && <Drive />}
          {page === "管理" && <Manage key={space.id} />}
          {page === "成员" && <People />}
          {page === "个人" && <Personal />}
          {reading && writable && !post?.locked && !panel && (
            <div className="vb-dock">
              <button type="button" onClick={compose}>
                <PenLine />
                写一条回复…
              </button>
            </div>
          )}
        </main>
      </div>
      {panel && <Overlay key={typeof panel === "string" ? panel : panel.kind} panel={panel} />}
      {!panel && s.toast && <output className="vb-toast">{s.toast}</output>}
    </Paper.Provider>
  );
}
function Spaces() {
  const { s, space, go, page } = useDesk();
  const daily = s.spaces
    .filter((v) => !v.archived && v.subscribed)
    .sort((a, b) => Number(b.isCommons) - Number(a.isCommons));
  return (
    <nav className="vb-spaces" aria-label="日常空间">
      {daily.map((v) => (
        <button
          type="button"
          key={v.id}
          aria-current={v.id === space.id && !["成员", "个人", "动态", "全部空间"].includes(page)}
          onClick={() => go("帖子", v.id)}
        >
          {v.visibility === "private" ? <LockKeyhole /> : <Hash />}
          {v.name}
        </button>
      ))}
      <button type="button" aria-current={page === "全部空间"} onClick={() => go("全部空间")}>
        <Grid2X2 />
        全部空间
      </button>
    </nav>
  );
}
function Avatar({ id }: { id: string }) {
  const { s } = useDesk();
  const tone = s.members.findIndex((m) => m.id === id) % 5;
  return (
    <span aria-hidden="true" className="vb-avatar" data-tone={tone}>
      {by(s, id).slice(-1)}
    </span>
  );
}
function panelTitle(panel: NonNullable<Panel>, replying: boolean) {
  if (typeof panel === "string") return panel;
  if (panel.kind !== "撰写") return panel.kind;
  if (panel.edit) return "编辑内容";
  return replying ? "写回复" : "发新帖";
}
function Overlay({ panel }: { panel: NonNullable<Panel> }) {
  const { show, post, s } = useDesk();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  const title = panelTitle(panel, !!post);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="vb-sheet"
      data-panel={typeof panel === "string" ? panel : panel.kind}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          show(null);
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            show(null);
        }
      }}
    >
      <div className="vb-between vb-sheethead">
        <strong>{title}</strong>
        <button type="button" aria-label="关闭" onClick={() => show(null)}>
          <X />
        </button>
      </div>
      {typeof panel === "string" ? (
        <>
          {panel === "切换空间" && <Spaces />}
          {panel === "邀请成员" && <Links />}
          {panel === "上传文件" && <UploadForm />}
          {(panel === "新建空间" || panel === "新建文件夹") && (
            <Create folder={panel === "新建文件夹"} />
          )}
        </>
      ) : panel.kind === "资料" ? (
        <Profile id={panel.id} />
      ) : panel.kind === "撰写" ? (
        <Composer draft={panel} />
      ) : panel.kind === "附件" ? (
        <Attachment source={panel.source} />
      ) : (
        <Inspect target={panel.ref} />
      )}
      {s.toast && <output className="vb-feedback">{s.toast}</output>}
    </dialog>
  );
}
function Directory() {
  const { s, dispatch, go, show } = useDesk();
  return (
    <>
      <button className="vb-link" type="button" onClick={() => show("新建空间")}>
        <Plus />
        新建空间
      </button>
      {[false, true].map((archived) => (
        <section key={String(archived)}>
          <h2>{archived ? "已归档 · 只读" : "可访问空间"}</h2>
          {s.spaces
            .filter((v) => v.archived === archived)
            .map((v) => (
              <div key={v.id} className="vb-row">
                <button type="button" onClick={() => go("帖子", v.id)}>
                  {v.name}
                  {v.visibility === "private" && <LockKeyhole />}
                </button>
                {!archived && !v.isCommons && v.visibility === "open" && (
                  <button
                    type="button"
                    onClick={() => dispatch({ type: "subscribe", spaceId: v.id })}
                  >
                    {v.subscribed ? "取消订阅" : "订阅"}
                  </button>
                )}
              </div>
            ))}
        </section>
      ))}
    </>
  );
}
function Activity() {
  const { ctrl, s, read, dispatch } = useDesk();
  const actions = {
    trash: "移入回收站",
    restore: "恢复",
    purge: "永久清除",
    lock: "锁定",
    unlock: "解锁",
    archive: "归档",
    unarchive: "取消归档",
    pin: "置顶",
    unpin: "取消置顶",
    membership: "调整成员",
    visibility: "调整可见性",
  };
  return (
    <>
      {(["direct", "unread"] as const).map((k) => {
        const rows = ctrl.catchUp.filter((i) => i.kind === k);
        return (
          <section key={k}>
            <h2>{k === "direct" ? "直接协作" : "订阅未读"}</h2>
            {!rows.length && <p>暂无未读</p>}
            {rows.map((i) => {
              const p = s.posts.find((p) => p.id === i.postId);
              return (
                p && (
                  <div className="vb-row" key={i.entryId}>
                    <button type="button" onClick={() => read(p, i.entryId)}>
                      {headline(p, s)} #{i.seq}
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
      <h2>治理通知</h2>
      {s.notices.map((n) => (
        <p className="vb-meta" key={n.id}>
          {date(n.at)} · {by(s, n.actorId)} · {actions[n.action]} ·{" "}
          {
            { post: "帖子", entry: "发言", file: "文件", folder: "文件夹", space: "空间" }[
              n.targetKind
            ]
          }
        </p>
      ))}
    </>
  );
}
function Author({ id, mention = false }: { id: string; mention?: boolean }) {
  const { s, show } = useDesk();
  return id ? (
    <button className="vb-author" type="button" onClick={() => show({ kind: "资料", id })}>
      {mention ? "@" : <Avatar id={id} />}
      {by(s, id)}
    </button>
  ) : null;
}
function Profile({ id }: { id: string }) {
  const { s, ctrl, dispatch } = useDesk();
  const m = person(s, id);
  return (
    m && (
      <>
        <h2>{name(m)}</h2>
        <p>真实姓名：{m.realName}</p>
        <p>{m.bio}</p>
        {m.status === "deactivated" ? (
          <p>已停用</p>
        ) : (
          ctrl.actor?.orgAdmin &&
          id !== s.actorId && (
            <Confirm label="停用成员" run={() => dispatch({ type: "deactivate", memberId: id })} />
          )
        )}
      </>
    )
  );
}
function People() {
  const { ctrl, show } = useDesk();
  const [q, search] = useState("");
  return (
    <>
      {ctrl.actor?.orgAdmin && (
        <button type="button" className="vb-link" onClick={() => show("邀请成员")}>
          邀请成员
        </button>
      )}
      <input
        aria-label="查找成员"
        placeholder="搜索姓名或拼音"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      {ctrl.searchMembers(q).map((m) => (
        <div className="vb-row" key={m.id}>
          <Author id={m.id} />
          <span className="vb-meta">{m.realName}</span>
          {m.orgAdmin && <span>组织管理员</span>}
        </div>
      ))}
    </>
  );
}
function Links() {
  const { s, dispatch } = useDesk();
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          dispatch({
            type: "invite",
            expiresAt: new Date(Date.now() + Number(data.get("days")) * 86400000).toISOString(),
            maxUses: Number(data.get("uses")) || null,
          });
        }}
      >
        <label>
          有效天数
          <input required type="number" min="1" max="365" defaultValue="7" name="days" />
        </label>
        <label>
          使用次数（留空不限）
          <input type="number" min="1" defaultValue="1" name="uses" />
        </label>
        <button className="vb-primary" type="submit">
          生成邀请链接
        </button>
      </form>
      {[...s.invites].reverse().map((i) => {
        const url = new URL(location.href);
        url.searchParams.set("invite", i.code);
        url.searchParams.delete("embedded");
        url.searchParams.set("variant", "B");
        return (
          <section key={i.id}>
            <h2>{i.note ?? i.code}</h2>
            <p>
              {date(i.expiresAt)} 到期 · 已使用 {i.usedCount} 次
            </p>
            {i.revoked ? (
              "已撤销"
            ) : (
              <>
                <input
                  readOnly
                  aria-label="邀请链接"
                  onFocus={(e) => e.target.select()}
                  value={url.href}
                />
                <button
                  type="button"
                  onClick={() => dispatch({ type: "revoke-invite", inviteId: i.id })}
                >
                  撤销链接
                </button>
              </>
            )}
          </section>
        );
      })}
    </>
  );
}
function Personal() {
  const { s, dispatch } = useDesk();
  return (
    <>
      <div className="vb-identity">
        <Author id={s.actorId} />
        <div className="vb-segment">
          {(["system", "light", "dark"] as const).map((theme, i) => (
            <button
              key={theme}
              type="button"
              aria-pressed={s.theme === theme}
              onClick={() => dispatch({ type: "theme", theme })}
            >
              {["跟随系统", "浅色", "深色"][i]}
            </button>
          ))}
        </div>
      </div>
      <h2>设备会话</h2>
      <div className="vb-actions vb-sessions">
        <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "current" })}>
          退出当前设备
        </button>
        <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "all" })}>
          退出全部设备
        </button>
      </div>
      <h2>我的帖子</h2>
      <Posts posts={s.posts.filter((p) => p.entries[0]?.authorId === s.actorId)} />
    </>
  );
}

function opening(first: Line, s: State) {
  if (first.status !== "live") return "";
  const prose = first.blocks.find((b) => b.kind === "prose");
  const text = prose?.segments
    .map((t) => {
      if (typeof t === "string") return t;
      if (t.kind === "mention") return `@${by(s, t.memberId)}`;
      return t.kind === "link" ? t.label : "引用";
    })
    .join("")
    .replace(/^#{1,6} .+\n+/, "")
    .split("\n")[0]
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^(?:> |[-*] )|\*\*|\x60/g, "")
    .trim();
  const file = first.blocks.find((b) => b.kind === "attachment");
  return text || prose?.checklist?.[0]?.text || file?.caption || file?.fileName || "网盘引用";
}
function photoUrl(key?: AssetKey) {
  const asset = key && assets[key];
  return asset && "url" in asset ? asset.url : undefined;
}
function Posts({ posts }: { posts: Story[] }) {
  const { s, read, page, writable, show } = useDesk();
  const live = posts
    .filter((p) => p.status === "live")
    .sort(
      (a, b) =>
        (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) ||
        b.entries[0].createdAt.localeCompare(a.entries[0].createdAt),
    );
  if (!live.length)
    return (
      <div className="vb-empty">
        暂无帖子
        {writable && page === "帖子" && (
          <button type="button" className="vb-link" onClick={() => show({ kind: "撰写" })}>
            发第一篇帖子
          </button>
        )}
      </div>
    );
  return [true, false].map((pinned) => {
    const group = live.filter((p) => (p.pinnedAt != null) === pinned);
    if (!group.length) return null;
    return (
      <section className="vb-group" key={String(pinned)}>
        <h2>
          {pinned ? (
            <>
              <Pin />
              置顶
            </>
          ) : (
            "最新帖子"
          )}
        </h2>
        {group.map((p) => {
          const first = p.entries[0];
          const entries = p.entries.filter((e) => e.status === "live");
          const blocks = entries.flatMap((e) => e.blocks);
          const cover = blocks
            .map((b) => (b.kind === "attachment" ? photoUrl(b.assetKey) : undefined))
            .find(Boolean);
          const replies = entries.filter((e) => e.seq !== 1).length;
          const refs = blocks.filter((b) => b.kind === "reference").length;
          const total = entries.reduce(
            (n, e) => n + Object.values(e.reactions).reduce((sum, ids) => sum + ids.length, 0),
            0,
          );
          const excerpt = opening(first, s);
          return (
            <article className="vb-story" key={p.id}>
              {first.authorId && (
                <button
                  type="button"
                  className="vb-face"
                  aria-label={by(s, first.authorId)}
                  onClick={() => show({ kind: "资料", id: first.authorId })}
                >
                  <Avatar id={first.authorId} />
                </button>
              )}
              <div className="vb-summary">
                <button type="button" className="vb-title" onClick={() => read(p)}>
                  {p.locked && <LockKeyhole aria-label="已锁定" />}
                  {p.title || excerpt || "此内容不可用"}
                </button>
                {p.title && excerpt && <p className="vb-excerpt">{excerpt}</p>}
                <div className="vb-meta">
                  {first.authorId && <span>{by(s, first.authorId)}</span>}
                  {first.createdAt && (
                    <time dateTime={first.createdAt}> · {first.createdAt.slice(5, 10)}</time>
                  )}
                  {first.authorId && " · "}
                  {replies} 条回复
                  {refs > 0 && <span> · {refs} 项网盘引用</span>}
                  {total > 0 && <span> · {total} 次回应</span>}
                </div>
              </div>
              {cover && <img className="vb-cover" src={cover} alt="" />}
            </article>
          );
        })}
      </section>
    );
  });
}
function Confirm({ label, run }: { label: string; run: () => void }) {
  const [armed, set] = useState(false);
  return armed ? (
    <span className="vb-actions">
      <button
        type="button"
        onClick={() => {
          set(false);
          run();
        }}
      >
        确认{label}
      </button>
      <button type="button" onClick={() => set(false)}>
        取消
      </button>
    </span>
  ) : (
    <button type="button" onClick={() => set(true)}>
      {label}
    </button>
  );
}
function Reader({ post: p }: { post: Story }) {
  const { s, dispatch, manager, writable, go } = useDesk();
  const [order, setOrder] = useState<EntryOrderMode>("asc");
  const postId = p.id;
  return (
    <>
      {p.title && <h1>{p.title}</h1>}
      {p.locked && <p className="vb-note">帖子已锁定，不能回复或修改内容。</p>}
      <div className="vb-between vb-options">
        <div className="vb-segment">
          {(["asc", "desc", "smart"] as const).map((mode, i) => (
            <button
              key={mode}
              type="button"
              aria-pressed={mode === order}
              onClick={() => setOrder(mode)}
            >
              {["正序", "倒序", "智能归组"][i]}
            </button>
          ))}
        </div>
        {writable && (
          <details className="vb-more">
            <summary aria-label="帖子操作">
              <Ellipsis />
            </summary>
            <div className="vb-fly">
              {manager && (
                <>
                  <button
                    type="button"
                    onClick={() => dispatch({ type: p.pinnedAt == null ? "pin" : "unpin", postId })}
                  >
                    {p.pinnedAt == null ? "置顶" : "取消置顶"}
                  </button>
                  <button
                    type="button"
                    onClick={() => dispatch({ type: p.locked ? "unlock" : "lock", postId })}
                  >
                    {p.locked ? "解锁" : "锁定"}
                  </button>
                </>
              )}
              {(manager || p.entries.every((e) => e.authorId === s.actorId)) && (
                <Confirm label="移入回收站" run={() => dispatch({ type: "trash", postId })} />
              )}
              <button type="button" onClick={() => go("管理")}>
                回收站
              </button>
            </div>
          </details>
        )}
      </div>
      {buildOrderedEntries(p, order).map((row) =>
        row.entry ? (
          <EntryView key={row.id} p={p} line={row.entry} grouped={!!row.anchorId} />
        ) : (
          <p className="vb-note" key={row.id}>
            {row.placeholder}
          </p>
        ),
      )}
    </>
  );
}
function EntryView({ p, line: e, grouped }: { p: Story; line: Line; grouped: boolean }) {
  const { s, show, writable, manager, dispatch } = useDesk();
  const open = writable && !p.locked;
  const own = e.authorId === s.actorId;
  const parent = p.entries.find((other) => other.id === e.replyToEntryId);
  const ids = { postId: p.id, entryId: e.id };
  return (
    <article id={e.id} className="vb-entry" data-group={grouped}>
      <div>
        <div className="vb-actions vb-meta">
          <span className="vb-number">#{e.seq} ·</span>
          <Author id={e.authorId} />
          <time dateTime={e.createdAt}>· {e.createdAt.slice(5, 10)}</time>
          {e.editedAt && "已编辑"}
          {parent && <Jump line={parent} />}
        </div>
        {e.blocks.map((b) =>
          b.kind === "prose" ? (
            <div className="vb-prose" key={b.id}>
              <Prose segments={b.segments} post={p} />
              {b.checklist?.map((item) => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    disabled={!open || !own}
                    checked={item.checked}
                    onChange={() => dispatch({ type: "check", ...ids, itemId: item.id })}
                  />
                  {item.text}
                </label>
              ))}
            </div>
          ) : b.kind === "attachment" ? (
            <FileBlock key={b.id} block={b} source={{ ...ids, blockId: b.id }} />
          ) : (
            <Reference key={b.id} target={b} />
          ),
        )}
        <footer className="vb-actions vb-meta">
          <Responses line={e} open={open} postId={p.id} />
          {open && (
            <button type="button" onClick={() => show({ kind: "撰写", reply: e.id })}>
              回复
            </button>
          )}
          {open && own && (
            <button type="button" onClick={() => show({ kind: "撰写", edit: e.id })}>
              编辑
            </button>
          )}
          {writable && (manager || (open && own)) && (
            <Confirm label="删除发言" run={() => dispatch({ type: "trash", ...ids })} />
          )}
        </footer>
      </div>
    </article>
  );
}
function Responses({ line: e, open, postId }: { line: Line; open: boolean; postId: string }) {
  const { s, dispatch } = useDesk();
  const symbols = Object.keys(reactions()) as ReactionSymbol[];
  return (
    <details className="vb-more vb-react">
      <summary aria-label="回应">
        <SmilePlus />
        {symbols
          .filter((k) => e.reactions[k].length)
          .map((k) => (
            <span key={k}>
              {k} {e.reactions[k].length}
            </span>
          ))}
      </summary>
      <div className="vb-fly">
        {symbols.map((symbol) => (
          <div key={symbol} className="vb-actions">
            <button
              type="button"
              disabled={!open}
              aria-pressed={e.reactions[symbol].includes(s.actorId)}
              onClick={() => dispatch({ type: "react", postId, entryId: e.id, symbol })}
            >
              {symbol} {e.reactions[symbol].length}
            </button>
            {e.reactions[symbol].map((id) => (
              <Author key={id} id={id} />
            ))}
          </div>
        ))}
        <p>回应不代表已读回执</p>
      </div>
    </details>
  );
}
function Jump({ line }: { line?: Line }) {
  return line?.status === "live" ? (
    <button
      className="vb-link"
      type="button"
      onClick={() => document.getElementById(line.id)?.scrollIntoView()}
    >
      #{line.seq}
    </button>
  ) : (
    <span>此内容不可用</span>
  );
}
// Repeated cells and mentions are legal. Editing a text segment must not remount its textarea.
function keyedParts<T extends string | InlineToken>(parts: readonly T[], editing = false) {
  const counts = new Map<string, number>();
  return parts.map((value) => {
    const id = editing && typeof value === "string" ? "text" : JSON.stringify(value);
    const count = counts.get(id) ?? 0;
    counts.set(id, count + 1);
    return { value, key: `${id}:${count}` };
  });
}
function Prose({ segments, post }: { segments: Snapshot<InlineToken[]>; post: Story }) {
  const source = segments
    .map((t, i) => (typeof t === "string" ? t : `[引用](#vb-token-${i})`))
    .join("");
  function markdown(value: string) {
    return (
      <Markdown
        components={{
          a: ({ href, children }) => {
            const token = href?.startsWith("#vb-token-") ? segments[Number(href.slice(10))] : null;
            if (token && typeof token !== "string") {
              if (token.kind === "mention") return <Author id={token.memberId} mention />;
              if (token.kind === "entry_ref")
                return <Jump line={post.entries.find((e) => e.id === token.entryId)} />;
              href = token.href;
              children = token.label;
            }
            return href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              children
            );
          },
          img: ({ alt }) => <>{alt}</>,
        }}
      >
        {value}
      </Markdown>
    );
  }
  return (
    <>
      {keyedParts(
        source.split(/(\x60{3}[\s\S]*?\x60{3}|^\|[^\n]+\|\n\|[ :|-]+\|(?:\n\|[^\n]+\|)+)/gm),
      ).map(({ value: part, key }, i) => {
        if (i % 2 && part.startsWith("|")) {
          const [head, , ...rows] = part.split("\n");
          const cells = (line: string) => line.slice(1, -1).split("|");
          return (
            <div key={key} className="vb-table">
              <table>
                <thead>
                  <tr>
                    {keyedParts(cells(head)).map(({ value: c, key }) => (
                      <th key={key}>{markdown(c.trim())}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {keyedParts(rows).map(({ value: row, key }) => (
                    <tr key={key}>
                      {keyedParts(cells(row)).map(({ value: c, key }) => (
                        <td key={key}>{markdown(c.trim())}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return <Fragment key={key}>{markdown(part)}</Fragment>;
      })}
    </>
  );
}
function Reference({ target }: { target: ReferenceBlock }) {
  const { ctrl, show, go } = useDesk();
  const item = ctrl.resolveReference(target);
  return item ? (
    <button
      type="button"
      className="vb-ref"
      onClick={() =>
        "parentId" in item
          ? go("网盘", item.spaceId, { folderId: item.id })
          : show({ kind: "查看", ref: target })
      }
    >
      {"parentId" in item ? <Folder /> : photoUrl(item.assetKey) ? <ImageIcon /> : <FileText />}
      {item.name}
    </button>
  ) : (
    <span className="vb-ref vb-meta">
      <Ban />
      此内容不可用
    </span>
  );
}
function FileBlock({ block: b, source }: { block: Snapshot<AttachmentBlock>; source: Source }) {
  const { show, s } = useDesk();
  const canCopy = s.spaces.some((v) =>
    canCopyAttachment(source.postId, source.entryId, source.blockId, v.id, s),
  );
  const image = photoUrl(b.assetKey);
  const open = () => show({ kind: "附件", source });
  const copy = canCopy && (
    <button type="button" className="vb-link" onClick={open}>
      复制到网盘
    </button>
  );
  if (!image)
    return (
      <div className="vb-file">
        <button type="button" onClick={open}>
          <Paperclip />
          <span>{b.fileName}</span>
        </button>
        {copy}
      </div>
    );
  return (
    <figure>
      <button type="button" className="vb-image" onClick={open}>
        <img alt={b.caption || b.fileName} src={image} />
      </button>
      <figcaption>
        <span>{b.caption || b.fileName}</span>
        <a href={image} download={b.fileName}>
          下载
        </a>
        {copy}
      </figcaption>
    </figure>
  );
}
function Preview({ assetKey, title }: { assetKey?: AssetKey; title: string }) {
  const asset = assetKey && assets[assetKey];
  if (!asset) return <p>暂无预览</p>;
  const pages =
    "pages" in asset
      ? asset.pages.map((p) => [p.heading, ...p.lines].join("\n")).join("\n\n")
      : null;
  const image = "url" in asset ? asset.url : null;
  const demo =
    pages ??
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="42" fill="#146c99"/></svg>';
  const url =
    image ??
    (assetKey === "zip"
      ? "data:application/zip;base64,UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA=="
      : `data:${pages ? "text/plain" : "application/octet-stream"};charset=utf-8,${encodeURIComponent(demo)}`);
  return (
    <>
      {image ? (
        <img alt={title} src={image} />
      ) : pages ? (
        <iframe
          title={title}
          sandbox=""
          srcDoc={`<meta charset="utf-8"><style>body{margin:0;background:#ecefed;color:#161918;font:16px/26px system-ui}section{margin:12px;padding:28px 20px;background:white;white-space:pre-line;min-height:200px}section:first-line{font-weight:bold}</style>${pages
            .split("\n\n")
            .map((p) => `<section>${p}</section>`)
            .join("")}`}
        />
      ) : (
        <p>仅支持下载</p>
      )}
      <a href={url} download={pages ? `${title}.txt` : title}>
        {image ? "下载" : pages ? "下载文字版" : "下载演示副本"}
      </a>
    </>
  );
}
function Attachment({ source }: { source: Source }) {
  const { s, dispatch, show } = useDesk();
  const b = s.posts
    .find((p) => p.id === source.postId)
    ?.entries.find((e) => e.id === source.entryId)
    ?.blocks.find((b) => b.id === source.blockId);
  const spaces = s.spaces.filter((v) =>
    canCopyAttachment(source.postId, source.entryId, source.blockId, v.id, s),
  );
  const [dest, select] = useState(spaces[0]?.id);
  if (b?.kind !== "attachment") return <p>此内容不可用</p>;
  return (
    <>
      <h2>{b.fileName}</h2>
      <Preview title={b.fileName} assetKey={b.assetKey} />
      {spaces.length > 0 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            dispatch({
              type: "copy",
              ...source,
              spaceId: dest,
              folderId: String(new FormData(e.currentTarget).get("folder")) || null,
            });
            show(null);
          }}
        >
          <label>
            目标空间
            <select value={dest} onChange={(e) => select(e.target.value)}>
              {spaces.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <Folders key={dest} spaceId={dest} />
          <button type="submit" className="vb-primary">
            复制到网盘
          </button>
        </form>
      )}
    </>
  );
}
function pathTo(s: State, id: string | null) {
  const path: Snapshot<DriveFolder>[] = [];
  while (id) {
    const f = s.folders.find((f) => f.id === id);
    if (!f) break;
    path.unshift(f);
    id = f.parentId;
  }
  return path;
}
function Folders({
  spaceId,
  except,
  initial,
}: {
  spaceId: string;
  except?: string;
  initial?: string | null;
}) {
  const { s } = useDesk();
  const exclude = except ? treeIds(except, s) : new Set();
  return (
    <label>
      目标文件夹
      <select name="folder" defaultValue={initial ?? ""}>
        <option value="">根目录</option>
        {s.folders
          .filter((f) => f.spaceId === spaceId && f.status === "live" && !exclude.has(f.id))
          .map((f) => (
            <option key={f.id} value={f.id}>
              {pathTo(s, f.id)
                .map((p) => p.name)
                .join(" / ")}
            </option>
          ))}
      </select>
    </label>
  );
}
function Drive() {
  const { s, space, writable, go, folderId, show } = useDesk();
  const items = [
    ...s.folders.filter((f) => f.parentId === folderId),
    ...s.files.filter((f) => f.folderId === folderId),
  ].filter((i) => i.status === "live" && i.spaceId === space.id);
  const enter = (folderId: string | null) => go("网盘", space.id, { folderId });
  return (
    <>
      <div className="vb-actions vb-crumbs">
        <button type="button" onClick={() => enter(null)}>
          根目录
        </button>
        {pathTo(s, folderId).map((f) => (
          <Fragment key={f.id}>
            /
            <button type="button" onClick={() => enter(f.id)}>
              {f.name}
            </button>
          </Fragment>
        ))}
        {writable && (
          <button type="button" className="vb-link" onClick={() => show("新建文件夹")}>
            <Plus />
            新建文件夹
          </button>
        )}
      </div>
      {!items.length && (
        <p className="vb-empty">
          文件夹为空
          {writable && (
            <button type="button" onClick={() => show("上传文件")}>
              上传文件
            </button>
          )}
        </p>
      )}
      <div className="vb-folders">
        {items.map(
          (i) =>
            "parentId" in i && (
              <div key={i.id} className="vb-row">
                <button type="button" onClick={() => enter(i.id)}>
                  <Folder />
                  {i.name}
                </button>
                <button
                  type="button"
                  aria-label={`${i.name} 详情`}
                  onClick={() => show({ kind: "查看", ref: asRef(i) })}
                >
                  <Ellipsis />
                </button>
              </div>
            ),
        )}
      </div>
      <div className="vb-gallery">
        {items.map((i) => {
          if ("parentId" in i) return null;
          const src = photoUrl(i.assetKey);
          return (
            src && (
              <button
                key={i.id}
                type="button"
                onClick={() => show({ kind: "查看", ref: asRef(i) })}
              >
                <img alt="" src={src} />
                <span>{i.name}</span>
              </button>
            )
          );
        })}
      </div>
      {items.map(
        (i) =>
          !("parentId" in i) &&
          !photoUrl(i.assetKey) && (
            <div className="vb-row" key={i.id}>
              <button type="button" onClick={() => show({ kind: "查看", ref: asRef(i) })}>
                <FileText />
                {i.name}
              </button>
              <span className="vb-meta">{Math.ceil(i.sizeBytes / 1024)} KB</span>
              <ChevronRight />
            </div>
          ),
      )}
    </>
  );
}
function Inspect({ target }: { target: ReferenceBlock }) {
  const { ctrl, s, dispatch, show, go } = useDesk();
  const i = ctrl.resolveReference(target);
  if (!i) return <p>此内容不可用</p>;
  const folder = "parentId" in i;
  const parent = folder ? i.parentId : i.folderId;
  const writable = canWriteSpace(i.spaceId, s);
  const edit = writable && (canManageSpace(i.spaceId, s) || i.createdBy === s.actorId);
  const ids = { targetKind: target.targetKind, targetId: i.id };
  return (
    <>
      <h2>{i.name}</h2>
      <p className="vb-meta">
        <Author id={i.createdBy} /> · {date(i.createdAt)}
      </p>
      {folder ? (
        <button type="button" onClick={() => go("网盘", i.spaceId, { folderId: i.id })}>
          打开文件夹
        </button>
      ) : (
        <Preview assetKey={i.assetKey} title={i.name} />
      )}
      {writable && (
        <button
          type="button"
          className="vb-link"
          onClick={() => {
            go("帖子", i.spaceId);
            show({ kind: "撰写", share: target });
          }}
        >
          分享到帖子
        </button>
      )}
      {edit && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              dispatch({
                type: "rename",
                ...ids,
                name: String(new FormData(e.currentTarget).get("name")),
              });
            }}
          >
            <label>
              名称
              <input name="name" defaultValue={i.name} required pattern=".*\S.*" />
            </label>
            <button type="submit">重命名</button>
          </form>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              dispatch({
                type: "move",
                ...ids,
                parentId: String(new FormData(e.currentTarget).get("folder")) || null,
              });
              show(null);
            }}
          >
            <Folders spaceId={i.spaceId} initial={parent} except={folder ? i.id : undefined} />
            <button type="submit">移动</button>
          </form>
          {folder && !canTrashFolderTree(i.id, s) ? (
            <p>文件夹包含其他成员的内容，无法删除。</p>
          ) : (
            <Confirm
              label="移入回收站"
              run={() => {
                dispatch({ type: "trash", ...ids });
                show(null);
              }}
            />
          )}
        </>
      )}
    </>
  );
}
const keys = Object.keys(assets) as AssetKey[];
function UploadForm() {
  const { s, space, folderId, dispatch, show } = useDesk();
  const [assetKey, pick] = useState<AssetKey>(keys[0]);
  const [previous, set] = useState<string[] | null>(null);
  const file =
    previous &&
    s.files.find(
      (f) => !previous.includes(f.id) && f.assetKey === assetKey && f.spaceId === space.id,
    );
  return file ? (
    <>
      <p>已上传 {file.name}</p>
      <button
        className="vb-primary"
        type="button"
        onClick={() => show({ kind: "撰写", share: asRef(file) })}
      >
        分享到帖子
      </button>
    </>
  ) : (
    <>
      <select
        aria-label="选择文件"
        value={assetKey}
        onChange={(e) => pick(e.target.value as AssetKey)}
      >
        {keys.map((k) => (
          <option key={k} value={k}>
            {assets[k].fileName}
          </option>
        ))}
      </select>
      {s.uploadStall && <p>上传暂停，请稍后重试。</p>}
      <button
        className="vb-primary"
        disabled={s.uploadStall}
        type="button"
        onClick={() => {
          set(s.files.map((f) => f.id));
          dispatch({ type: "upload", spaceId: space.id, folderId, assetKey });
        }}
      >
        上传
      </button>
    </>
  );
}
function Create({ folder }: { folder: boolean }) {
  const { dispatch, space, folderId, show } = useDesk();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const name = String(data.get("name"));
        dispatch(
          folder
            ? { type: "create-folder", name, spaceId: space.id, parentId: folderId }
            : { type: "create-space", name, visibility: data.has("private") ? "private" : "open" },
        );
        show(null);
      }}
    >
      <label>
        名称
        <input required name="name" pattern=".*\S.*" />
      </label>
      {!folder && (
        <label>
          <input type="checkbox" name="private" />
          私密空间
        </label>
      )}
      <button type="submit" className="vb-primary">
        创建
      </button>
    </form>
  );
}

function Composer({ draft }: { draft: Extract<Panel, { kind: "撰写" }> }) {
  const { s, ctrl, dispatch, space, post, go, show } = useDesk();
  const edit = post?.entries.find((e) => e.id === draft.edit);
  const reply = post?.entries.find((e) => e.id === draft.reply);
  const [title, setTitle] = useState(edit?.seq === 1 ? (post?.title ?? "") : "");
  const [blocks, set] = useState<Block[]>(() =>
    edit ? JSON.parse(JSON.stringify(edit.blocks)) : draft.share ? [draft.share] : [],
  );
  const [q, search] = useState("");
  const [href, link] = useState("");
  const [body, write] = useState("");
  const [task, check] = useState("");
  const [pending, wait] = useState<string[]>([]);
  function addToken(token: Exclude<InlineToken, string>) {
    const tail = blocks.at(-1);
    const text = token.kind === "mention" ? body.replace(/@$/, "") : body;
    const segments = [...(text ? [text] : []), token];
    if (tail?.kind === "prose")
      set([...blocks.slice(0, -1), { ...tail, segments: [...tail.segments, ...segments] }]);
    else set([...blocks, { kind: "prose", id: crypto.randomUUID(), segments }]);
    write("");
  }
  function flush(): Block[] {
    return body.trim()
      ? [...blocks, { kind: "prose", id: crypto.randomUUID(), segments: [body] }]
      : blocks;
  }
  function change(b: Block) {
    set(blocks.map((other) => (other.id === b.id ? b : other)));
  }
  const stalled = s.uploadStall && pending.some((id) => blocks.some((b) => b.id === id));
  const entries = post?.entries.filter((e) => e.status === "live") ?? [];
  const invalid = blocks.some((b) =>
    b.kind === "reference"
      ? !ctrl.resolveReference(b)
      : b.kind === "attachment"
        ? b.uploading || b.uploadError
        : b.segments.some(
            (t) =>
              typeof t !== "string" &&
              (t.kind === "entry_ref"
                ? !entries.some((e) => e.id === t.entryId)
                : t.kind === "mention" && person(s, t.memberId)?.status !== "active"),
          ),
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const content = flush().filter(
          (b) =>
            b.kind !== "prose" ||
            b.checklist?.length ||
            b.segments.some((t) => typeof t !== "string" || t.trim()),
        );
        if (!content.length || invalid || stalled) return;
        if (post) {
          if (edit)
            dispatch({ type: "edit", postId: post.id, entryId: edit.id, title, blocks: content });
          else
            dispatch({
              type: "reply",
              postId: post.id,
              replyToEntryId: reply?.id,
              blocks: content,
            });
          show(null);
        } else {
          dispatch({ type: "create-post", spaceId: space.id, title, blocks: content });
          go("帖子");
        }
      }}
    >
      {(!post || edit?.seq === 1) && (
        <input
          aria-label="标题"
          placeholder="标题（选填）"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {reply && (
        <p>
          回复 {by(s, reply.authorId)} 的 #{reply.seq}
        </p>
      )}
      {blocks.map((b) => (
        <div className="vb-draft" key={b.id}>
          {b.kind === "prose" ? (
            <>
              {keyedParts(b.segments, true).map(({ value: t, key }, i) =>
                typeof t === "string" ? (
                  <textarea
                    key={key}
                    aria-label="编辑正文"
                    value={t}
                    onChange={(e) =>
                      change({
                        ...b,
                        segments: b.segments.map((v, j) => (i === j ? e.target.value : v)),
                      })
                    }
                  />
                ) : (
                  <button
                    key={key}
                    type="button"
                    onClick={() => change({ ...b, segments: b.segments.filter((_, j) => i !== j) })}
                  >
                    {t.kind === "mention"
                      ? `@${by(s, t.memberId)}`
                      : t.kind === "link"
                        ? t.label
                        : "#" +
                          (entries.find((e) => e.id === t.entryId)?.seq ?? "此内容不可用")}{" "}
                    <X />
                  </button>
                ),
              )}
              {b.checklist?.map((c) => (
                <label key={c.id}>
                  <input
                    type="checkbox"
                    checked={c.checked}
                    onChange={() =>
                      change({
                        ...b,
                        checklist: b.checklist?.map((v) =>
                          c.id === v.id ? { ...v, checked: !v.checked } : v,
                        ),
                      })
                    }
                  />
                  {c.text}
                </label>
              ))}
            </>
          ) : b.kind === "reference" ? (
            (ctrl.resolveReference(b)?.name ?? "此内容不可用")
          ) : (
            b.fileName
          )}
          <Confirm
            label={b.kind === "reference" ? "移除引用" : "移除内容"}
            run={() => set(blocks.filter((v) => v.id !== b.id))}
          />
        </div>
      ))}
      <textarea
        aria-label="正文"
        value={body}
        onChange={(e) => write(e.target.value)}
        placeholder="写下正文，支持 Markdown"
      />
      <details open={body.endsWith("@") || undefined}>
        <summary>@ 提及成员</summary>
        <input value={q} onChange={(e) => search(e.target.value)} placeholder="搜索姓名或拼音" />
        {ctrl.searchMembers(q).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => addToken({ kind: "mention", memberId: m.id })}
          >
            {name(m)}（{m.realName}）
          </button>
        ))}
      </details>
      {post && (
        <select
          aria-label="引用发言"
          value=""
          onChange={(e) => addToken({ kind: "entry_ref", entryId: e.target.value })}
        >
          <option disabled value="">
            引用发言
          </option>
          {entries.map((e) => (
            <option key={e.id} value={e.id}>
              #{e.seq} · {by(s, e.authorId)}
            </option>
          ))}
        </select>
      )}
      <details>
        <summary>插入链接或清单</summary>
        <input value={href} onChange={(e) => link(e.target.value)} placeholder="https://" />
        <button
          type="button"
          disabled={!/^https?:\/\//i.test(href) || !URL.canParse(href)}
          onClick={() => {
            addToken({ kind: "link", href, label: href });
            link("");
          }}
        >
          插入链接
        </button>
        <input value={task} onChange={(e) => check(e.target.value)} placeholder="清单事项" />
        <button
          type="button"
          disabled={!task.trim()}
          onClick={() => {
            set([
              ...flush(),
              {
                kind: "prose",
                id: crypto.randomUUID(),
                segments: [],
                checklist: [{ id: crypto.randomUUID(), text: task, checked: false }],
              },
            ]);
            write("");
            check("");
          }}
        >
          添加事项
        </button>
      </details>
      <select
        aria-label="添加附件"
        value=""
        onChange={(e) => {
          const assetKey = e.target.value as AssetKey;
          const { fileName, mimeType, sizeBytes } = assets[assetKey];
          const id = crypto.randomUUID();
          wait([...pending, id]);
          set([...flush(), { kind: "attachment", id, assetKey, fileName, mimeType, sizeBytes }]);
          write("");
        }}
      >
        <option disabled value="">
          添加附件
        </option>
        {keys.map((k) => (
          <option key={k} value={k}>
            {assets[k].fileName}
          </option>
        ))}
      </select>
      <select
        aria-label="引用网盘"
        value=""
        onChange={(e) => {
          const target = [...s.files, ...s.folders].find((f) => f.id === e.target.value);
          if (target) {
            set([...flush(), { ...asRef(target), id: crypto.randomUUID() }]);
            write("");
          }
        }}
      >
        <option disabled value="">
          引用网盘
        </option>
        {[...s.files, ...s.folders]
          .filter((i) => ctrl.resolveReference(asRef(i)))
          .map((i) => (
            <option key={i.id} value={i.id}>
              {s.spaces.find((v) => v.id === i.spaceId)?.name} / {i.name}
            </option>
          ))}
      </select>
      {stalled && <p>上传暂停，完成后才能发布。</p>}
      {invalid && <p>请先移除不可用的内容。</p>}
      <button
        type="submit"
        className="vb-primary"
        disabled={stalled || invalid || (!blocks.length && !body.trim())}
      >
        {edit ? "保存" : post ? "发布回复" : "发布帖子"}
      </button>
    </form>
  );
}
function Manage() {
  const { s, ctrl, space: v, manager, dispatch } = useDesk();
  const [members, setMembers] = useState<string[]>([...v.managerIds]);
  const [managers, setManagers] = useState<string[]>([...v.managerIds]);
  const spaceId = v.id;
  const privateSpace = v.visibility === "private";
  const posts = s.posts.filter((p) => p.spaceId === spaceId);
  const items = [...s.folders, ...s.files].filter((f) => f.spaceId === spaceId);
  const contributors = new Set([
    ...posts.flatMap((p) => p.entries.map((e) => e.authorId)),
    ...items.map((f) => f.createdBy),
  ]);
  const active = ctrl.searchMembers("");
  const excluded = active.filter((m) => contributors.has(m.id) && !members.includes(m.id));
  return (
    <>
      <h2>空间设置</h2>
      <p>
        {privateSpace ? "私密空间" : "开放空间"}
        {v.archived ? " · 已归档" : ""}
      </p>
      {manager && (
        <>
          {!v.isCommons && (
            <Confirm
              label={v.archived ? "取消归档" : "归档空间"}
              run={() => dispatch({ type: v.archived ? "unarchive" : "archive", spaceId })}
            />
          )}
          {!v.isCommons &&
            !v.archived &&
            (privateSpace ? (
              <>
                <button type="button" disabled>
                  转为开放
                </button>
                <p>请先归档，再新建开放空间并手动复制文件。</p>
              </>
            ) : (
              <details>
                <summary>转为私密</summary>
                {active.map((m) => (
                  <div className="vb-row" key={m.id}>
                    {name(m)}（{m.realName}）
                    <select
                      aria-label={`${m.realName} 的权限`}
                      value={
                        managers.includes(m.id)
                          ? "manager"
                          : members.includes(m.id)
                            ? "member"
                            : "none"
                      }
                      onChange={(e) => {
                        const role = e.target.value;
                        setMembers([
                          ...members.filter((id) => id !== m.id),
                          ...(role === "none" ? [] : [m.id]),
                        ]);
                        setManagers([
                          ...managers.filter((id) => id !== m.id),
                          ...(role === "manager" ? [m.id] : []),
                        ]);
                      }}
                    >
                      <option value="none">不加入</option>
                      <option value="member">成员</option>
                      <option value="manager">管理员</option>
                    </select>
                  </div>
                ))}
                {!!excluded.length && (
                  <p className="vb-note">
                    以下贡献者将失去访问权限：{excluded.map((m) => m.realName).join("、")}。
                  </p>
                )}
                {managers.length ? (
                  <Confirm
                    label="转为私密"
                    run={() =>
                      dispatch({
                        type: "visibility",
                        spaceId,
                        visibility: "private",
                        memberIds: members,
                        managerIds: managers,
                      })
                    }
                  />
                ) : (
                  <p>请至少选择一名管理员。</p>
                )}
              </details>
            ))}
          <details>
            <summary>{privateSpace ? "添加和管理成员" : "管理空间管理员"}</summary>
            {active
              .filter((m) => !v.archived || !privateSpace || v.memberIds.includes(m.id))
              .map((m) => {
                const admin = v.managerIds.includes(m.id);
                const member = !privateSpace || v.memberIds.includes(m.id);
                function role(role: "manager" | "member" | "remove") {
                  dispatch({ type: "membership", role, memberId: m.id, spaceId });
                }
                return (
                  <div className="vb-row" key={m.id}>
                    <span>
                      {name(m)}（{m.realName}）{admin && " · 管理员"}
                    </span>
                    {!member && (
                      <button type="button" onClick={() => role("member")}>
                        添加成员
                      </button>
                    )}
                    {!admin ? (
                      <button type="button" onClick={() => role("manager")}>
                        设为管理员
                      </button>
                    ) : (
                      !v.archived && (
                        <button type="button" onClick={() => role("member")}>
                          取消管理员
                        </button>
                      )
                    )}
                    {privateSpace && member && <Confirm label="移除" run={() => role("remove")} />}
                  </div>
                );
              })}
          </details>
        </>
      )}
      <h2>回收站</h2>
      {v.archived ? <p>取消归档后可恢复内容。</p> : <Trash posts={posts} items={items} />}
    </>
  );
}
function Trash({ posts, items }: { posts: Story[]; items: Item[] }) {
  const { s, manager, dispatch } = useDesk();
  const rows: ReactNode[] = [];
  function row(id: string, label: string, action: (type: "restore" | "purge") => Action) {
    rows.push(
      <div key={id} className="vb-row">
        <span>{label}</span>
        <button type="button" onClick={() => dispatch(action("restore"))}>
          恢复
        </button>
        {manager && <Confirm label="永久清除" run={() => dispatch(action("purge"))} />}
      </div>,
    );
  }
  for (const p of posts) {
    if (p.status === "trashed") {
      row(p.id, headline(p, s), (type) => ({ type, postId: p.id }));
      continue;
    }
    for (const e of p.entries) {
      if (e.status === "live") continue;
      // The projection redacts both kinds of unavailable entry. Only #2 starts in Trash.
      const last = s.notices.find((n) => n.targetKind === "entry" && n.targetId === e.id);
      if (
        (last ? last.action === "trash" : e.id === "p-c1-e2") &&
        (manager || (!p.locked && last?.actorId === s.actorId))
      )
        row(e.id, `${headline(p, s)} · #${e.seq}`, (type) => ({
          type,
          postId: p.id,
          entryId: e.id,
        }));
    }
  }
  for (const item of items)
    if (item.status === "trashed")
      row(item.id, item.name, (type) => ({
        type,
        targetKind: asRef(item).targetKind,
        targetId: item.id,
      }));
  return rows.length ? rows : <p>回收站为空</p>;
}
