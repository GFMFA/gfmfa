import {
  ArrowLeft,
  Bell,
  ChevronDown,
  ChevronRight,
  CircleOff,
  Download,
  Ellipsis,
  FileText,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  LockKeyhole,
  Hash,
  MessageSquare,
  Pin,
  Plus,
  Grid2X2,
  Users,
  X,
} from "lucide-react";
import {
  createContext,
  useCallback,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import Markdown from "react-markdown";
import { type AssetKey, assets } from "../assets.ts";
import { displayMemberName } from "../store.ts";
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
  reference,
  type Snapshot,
  type Space,
  type State,
} from "../types.ts";
import "./variant-c.css";

type Room = Snapshot<Space>;
type Thread = Snapshot<Post>;
type Row = Snapshot<Entry>;
type Item = Snapshot<DriveFile | DriveFolder>;
type Page = "空间" | "全部空间" | "动态" | "成员" | "我的";
type Route = {
  page?: Page;
  space?: string;
  post?: string;
  folder?: string | null;
  drive?: boolean;
  entry?: string;
};
type Panel = {
  title: string;
  content: ReactNode;
  kind?: "spaces" | "tree" | "preview" | "menu" | "lightbox";
  anchor?: DOMRect;
};
type Studio = PrototypeController & {
  room: Room;
  go: (route: Route) => void;
  open: (panel: Panel) => void;
  close: () => void;
  send: (action: Action) => void;
};
const Context = createContext<Studio | null>(null);
function useStudio() {
  const value = useContext(Context);
  if (!value) throw new Error("Missing studio");
  return value;
}
function name(s: State, id: string) {
  const person = s.members.find((m) => m.id === id);
  return person ? displayMemberName(person) : "此内容不可用";
}
function date(at: string) {
  return at.slice(5, 10);
}

function opening(p: Thread, s: State) {
  return excerpt(p.entries[0], s);
}
function excerpt(entry: Row, s: State) {
  const block = entry?.blocks[0];
  if (!block) return "此内容不可用";
  if (block.kind === "attachment") return block.fileName;
  if (block.kind === "reference") return "网盘引用";
  return (
    block.segments
      .map((t) =>
        typeof t === "string"
          ? t
          : t.kind === "mention"
            ? "@" + name(s, t.memberId)
            : t.kind === "link"
              ? t.label
              : "引用",
      )
      .join("")
      .replace(/^#+\s*/, "")
      .replace(/\n(?:> |\| |- ).*$/s, "")
      .replace(/\s+/g, " ")
      .trim() ||
    block.checklist?.[0]?.text ||
    "清单"
  );
}
function headline(p: Thread, s: State) {
  return p.title || opening(p, s);
}
function Avatar({ id }: { id: string }) {
  const { state } = useStudio();
  const tone = Array.from(id).reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 0) % 6;
  return (
    <span aria-hidden="true" className="vc-avatar" data-tone={tone}>
      {id ? name(state, id).slice(0, 1) : "–"}
    </span>
  );
}
export function VariantC({ ctrl }: { ctrl: PrototypeController }) {
  const incoming = new URLSearchParams(location.search).get("invite");
  useEffect(() => {
    if (incoming === null) return;
    const current = new URL(location.href);
    current.searchParams.delete("invite");
    history.replaceState(history.state, "", current);
    ctrl.dispatch({ type: "select-invite", code: incoming });
    ctrl.dispatch({ type: "invite-preview" });
  }, [ctrl, incoming]);
  return (
    <div className="vc-root">
      {incoming !== null ? null : ctrl.state.actorMode === "invite-preview" ? (
        <Invite key={ctrl.state.activeInviteCode} ctrl={ctrl} />
      ) : (
        <Workspace ctrl={ctrl} />
      )}
      {ctrl.state.toast && (document.documentElement.dataset.embedded || !ctrl.actor) && (
        <output className="vc-toast">{ctrl.state.toast}</output>
      )}
    </div>
  );
}
function Invite({ ctrl }: { ctrl: PrototypeController }) {
  const invite = ctrl.state.invitePreviews.find((i) => i.code === ctrl.state.activeInviteCode);
  const [email, setEmail] = useState("");
  const [next, setNext] = useState(false);
  const unavailable = {
    expired: "邀请链接已过期",
    revoked: "邀请链接已撤销",
    exhausted: "邀请名额已用尽",
  };
  return (
    <main className="vc-center">
      <section className="vc-card vc-stack">
        <svg className="vc-seal" viewBox="0 0 64 64" fill="none" stroke="currentColor" aria-hidden="true">
          <circle cx="32" cy="32" r="29" />
          <path d="M18 46V30a14 14 0 0 1 28 0v16M12 46h40M24 46V30a8 8 0 0 1 16 0v16" />
          <path d="M32 27v10m-5-5h10" strokeLinecap="round" />
          <path d="M26 51h12" />
        </svg>
        <h1>受邀加入私密协作家园</h1>
        {invite?.status === "valid" ? (
          <>
            <div className="vc-steps">
              <span aria-current={!next ? "step" : undefined}><b>1</b>验证邮箱</span>
              <ChevronRight />
              <span aria-current={next ? "step" : undefined}><b>2</b>填写姓名</span>
            </div>
            <form
              key={String(next)}
              className="vc-stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (!next) {
                  setNext(true);
                  return;
                }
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
                  <div className="vc-line">
                    <span className="vc-grow">{email}</span>
                    <button type="button" className="vc-inline" onClick={() => setNext(false)}>
                      修改邮箱
                    </button>
                  </div>
                  <label>
                    真实姓名
                    <input name="real" autoComplete="name" required pattern=".*\S.*" />
                  </label>
                  <label>
                    显示名（选填）
                    <input name="display" autoComplete="nickname" />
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
              <button className="vc-primary">{next ? "激活账号" : "发送验证并继续"}</button>
              {!next && <small>预览此页不会消耗邀请名额。</small>}
            </form>
          </>
        ) : (
          <div className="vc-unavailable" role="status">
            <CircleOff />
            <h2>{invite ? unavailable[invite.status] : "邀请链接无效"}</h2>
            <p>请联系邀请人，获取新的邀请链接。</p>
          </div>
        )}
      </section>
    </main>
  );
}
const destinations = ["动态", "成员", "我的"] as const;
function Workspace({ ctrl }: { ctrl: PrototypeController }) {
  const { state: s, dispatch } = ctrl;
  const [route, setRoute] = useState<Route>({});
  const [panel, setPanel] = useState<Panel | null>(null);
  const close = useCallback(() => setPanel(null), []);
  const access = s.spaces.map((v) => v.id).join("/");
  const [previousAccess, setPreviousAccess] = useState(access);
  // Drop previews with stale filenames without remounting a still-readable thread.
  if (previousAccess !== access) {
    setPreviousAccess(access);
    setPanel(null);
    if (route.space && !s.spaces.some((v) => v.id === route.space)) setRoute({});
  }
  const room = s.spaces.find((v) => v.id === route.space) ?? s.spaces.find((v) => v.isCommons);
  if (!room) return null;
  const page = route.page ?? "空间";
  const post = s.posts.find(
    (p) => p.spaceId === room.id && p.id === route.post && p.status === "live",
  );
  const home = page === "空间";
  const drive = home && route.drive;

  const members = s.members.filter(
    (m) => m.status === "active" && (room.visibility === "open" || room.memberIds.includes(m.id)),
  );
  const manager = canManageSpace(room.id, s);
  const folder =
    s.folders.find((f) => f.id === route.folder && f.spaceId === room.id && f.status === "live")
      ?.id ?? null;

  function go(next: Route) {
    close();
    setRoute(next);
    window.scrollTo(0, 0);
    if (next.entry) requestAnimationFrame(() => jump(next.entry));
  }
  function send(a: Action) {
    dispatch(a);
    close();
  }
  const ctx = { ...ctrl, room, go, open: setPanel, close, send };
  const spaces = () => setPanel({ title: "空间", kind: "spaces", content: <Spaces /> });
  const action =
    home && !room.archived && !post?.locked ? (
      drive ? (
        <button
          className="vc-primary"
          onClick={() => setPanel({ title: "上传文件", content: <UploadFiles folder={folder} /> })}
        >
          <Plus />
          上传<span className="vc-wide">文件</span>
        </button>
      ) : (
        <button
          className="vc-primary"
          onClick={() =>
            setPanel({ title: post ? "回复" : "发新帖", content: <Composer post={post} /> })
          }
        >
          <Plus />
          {post ? "回复" : "发新帖"}
        </button>
      )
    ) : page === "成员" && ctrl.actor?.orgAdmin ? (
      <button
        className="vc-primary"
        onClick={() => setPanel({ title: "邀请成员", content: <Links /> })}
      >
        邀请成员
      </button>
    ) : page === "全部空间" ? (
      <button
        className="vc-primary"
        onClick={() => setPanel({ title: "新建空间", content: <NewSpace /> })}
      >
        新建空间
      </button>
    ) : page === "动态" ? (
      <button className="vc-inline" disabled={!ctrl.catchUp.length} onClick={markAllRead}>
        全部标为已读
      </button>
    ) : null;

  function markAllRead() {
    const latest = new Map<string, number>();
    for (const { postId, seq } of ctrl.catchUp) {
      latest.set(postId, Math.max(latest.get(postId) ?? 0, seq));
    }
    for (const [postId, seq] of latest) dispatch({ type: "read", postId, seq });
  }

  const back = () => go({ space: room.id });
  const reply = () => setPanel({ title: "回复", content: <Composer post={post} /> });
  const utilities = destinations.map((label) => (
    <button
      key={label}
      aria-label={label}
      title={label}
      aria-pressed={page === label}
      onClick={() => go({ page: label, space: room.id })}
    >
      {label === "我的" ? <Avatar id={s.actorId} /> : label === "动态" ? <Bell /> : <Users />}
      <span className="vc-wide">{label === "我的" ? name(s, s.actorId) : label}</span>
      {label === "动态" && ctrl.catchUp.length > 0 && (
        <span className="vc-badge">{ctrl.catchUp.length}</span>
      )}
    </button>
  ));
  return (
    <Context.Provider value={ctx}>
      <div inert={!!panel}>
        <header className="vc-top">
          <div className="vc-top-inner">
            <button className="vc-brand vc-wide" onClick={() => go({})}>
              <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
                <rect width="32" height="32" rx="10" fill="currentColor" />
                <path d="M15 5Q16 15 26 16Q16 17 15 27Q14 17 4 16Q14 15 15 5" fill="var(--vc-on)" />
                <circle cx="24" cy="8" r="2" fill="var(--vc-on)" />
              </svg>
              {s.organization.productName}
            </button>
            <span className="vc-wide vc-context vc-truncate">/　{room.name}</span>
            <div className="vc-mobile vc-mobile-head">
              {post || !home ? (
                <button onClick={back}>
                  <ArrowLeft />
                  <span className="vc-truncate">返回 {room.name}</span>
                </button>
              ) : (
                <button onClick={spaces} aria-label={"切换空间：" + room.name}>
                  <span className="vc-truncate">{room.name}</span>
                  <ChevronDown />
                </button>
              )}
            </div>
            <nav className="vc-tools">{utilities}</nav>
          </div>
        </header>
        <div className="vc-layout">
          <aside className="vc-sidebar">
            <Spaces />
            {drive && (
              <details open>
                <summary>文件夹</summary>
                <Tree
                  spaceId={room.id}
                  current={folder}
                  select={(id) => go({ space: room.id, drive: true, folder: id })}
                />
              </details>
            )}
          </aside>
          <main key={page + room.id + (post?.id ?? "")}>
            {!post && (
              <div className={home ? "vc-heading vc-wide" : "vc-heading"}>
                {!home && (
                  <button className="vc-wide" onClick={back} aria-label="返回空间">
                    <ArrowLeft />
                  </button>
                )}
                <div className="vc-grow">
                  <h1>{home ? room.name : page}</h1>
                  {home && (
                    <p className="vc-muted">
                      {room.isCommons
                        ? "与所有成员分享近况、提问和讨论。"
                        : room.visibility === "private" ? "仅空间成员可见。" : "向所有成员开放。"}
                    </p>
                  )}
                </div>
                {home ? (
                  <button className="vc-members" onClick={() => go({ page: "成员", space: room.id })}>
                    {members.slice(0, 3).map((m) => <Avatar key={m.id} id={m.id} />)}
                    {members.length} 位成员
                  </button>
                ) : action}
              </div>
            )}
            {home && !post && (
              <nav className="vc-tabs">
                <button aria-current={!drive} onClick={back}>
                  帖子
                </button>
                <button aria-current={!!drive} onClick={() => go({ space: room.id, drive: true })}>
                  网盘
                </button>
                {(manager || hasTrash(s, room)) && (
                  <button onClick={() => setPanel({ title: "管理", content: <Manage /> })}>
                    管理
                  </button>
                )}
                <div className="vc-action">{action}</div>
              </nav>
            )}
            {home && room.archived && (
              <p className="vc-note">空间已归档，仅供阅读。可将附件复制到其他可写空间。</p>
            )}
            {!home ? (
              <div className="vc-utility">
                {page === "全部空间" ? (
                  <Spaces all />
                ) : page === "动态" ? (
                  <Activity />
                ) : page === "成员" ? (
                  <Directory />
                ) : (
                  <Personal />
                )}
              </div>
            ) : post ? (
              <section className="vc-reading">
                <div className="vc-line">
                  <button className="vc-grow vc-wide" onClick={back}>
                    <ArrowLeft />
                    返回列表
                  </button>
                  <PostMenu post={post} />
                </div>
                {post.title && <h1>{post.title}</h1>}
                <Discussion post={post} />
                {!room.archived && !post.locked && (
                  <button className="vc-reply vc-wide" onClick={reply}>
                    <Avatar id={s.actorId} />
                    写一条回复…
                  </button>
                )}
              </section>
            ) : drive ? (
              <Drive folder={folder} />
            ) : (
              <Posts posts={s.posts.filter((p) => p.spaceId === room.id)} />
            )}
          </main>
        </div>
        {post && !room.archived && !post.locked && (
          <div className="vc-dock vc-mobile">
            <button className="vc-reply" onClick={reply}>写一条回复…</button>
          </div>
        )}
      </div>
      {panel && <Overlay panel={panel} key={panel.title} />}
    </Context.Provider>
  );
}
function Overlay({ panel }: { panel: Panel }) {
  const { close } = useStudio();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    box.current?.focus();
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", escape);
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [close]);
  const a = panel.anchor;
  return (
    <div
      className={"vc-layer vc-" + (panel.kind ?? "sheet")}
      style={
        a
          ? {
              left: Math.max(12, Math.min(innerWidth - 312, a.right - 288)),
              top: Math.max(12, Math.min(innerHeight - 420, a.bottom + 6)),
            }
          : undefined
      }
    >
      <button className="vc-scrim" tabIndex={-1} aria-label="取消" onClick={close} />
      <div className="vc-panel" role="dialog" aria-label={panel.title} ref={box} tabIndex={-1}>
        <div className="vc-bar">
          <strong className="vc-grow">{panel.title}</strong>
          <button aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {panel.content}
      </div>
    </div>
  );
}
function More({ children }: { children: ReactNode }) {
  const { open } = useStudio();
  return (
    <button
      aria-label="更多操作"
      className="vc-more"
      onClick={(e) =>
        open({
          title: "更多操作",
          kind: "menu",
          anchor: e.currentTarget.getBoundingClientRect(),
          content: <div className="vc-stack">{children}</div>,
        })
      }
    >
      <Ellipsis />
    </button>
  );
}
function Spaces({ all = false }: { all?: boolean }) {
  const { state: s, go, dispatch, room } = useStudio();
  const active = s.spaces.filter((v) => !v.archived);
  const daily = [
    ...active.filter((v) => v.isCommons),
    ...active.filter((v) => !v.isCommons && v.visibility === "open" && v.subscribed),
    ...active.filter((v) => v.visibility === "private"),
  ];
  function link(v: Room) {
    return (
      <div className="vc-line" key={v.id}>
        <button
          className="vc-grow"
          aria-current={!all && room.id === v.id}
          onClick={() => go({ space: v.id })}
        >
          {v.visibility === "open" ? <Hash /> : <LockKeyhole aria-label="私密" />}
          <span className="vc-truncate">{v.name}</span>
        </button>
        {all && !v.isCommons && !v.archived && v.visibility === "open" && (
          <button onClick={() => dispatch({ type: "subscribe", spaceId: v.id })}>
            {v.subscribed ? "取消订阅" : "订阅"}
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="vc-spaces">
      {all ? (
        <>
          <div className="vc-group">{active.map(link)}</div>
          {s.spaces.some((v) => v.archived) && (
            <>
              <h2>已归档 · 只读</h2>
              <div className="vc-group">{s.spaces.filter((v) => v.archived).map(link)}</div>
            </>
          )}
        </>
      ) : (
        <>
          {daily.map(link)}
          <button className="vc-all" onClick={() => go({ page: "全部空间", space: room.id })}>
            <Grid2X2 />
            全部空间
            <ChevronRight />
          </button>
        </>
      )}
    </div>
  );
}
function NewSpace() {
  const { send } = useStudio();
  return (
    <form
      className="vc-stack"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        send({
          type: "create-space",
          name: String(data.get("name")),
          visibility: data.has("private") ? "private" : "open",
        });
      }}
    >
      <input placeholder="空间名称" required name="name" />
      <label>
        <input type="checkbox" name="private" />
        私密空间
      </label>
      <button className="vc-primary">创建</button>
    </form>
  );
}
function Author({ id }: { id: string }) {
  const { state: s, open } = useStudio();
  const m = s.members.find((m) => m.id === id);
  if (!m) return <small>此内容不可用</small>;
  return (
    <button
      className="vc-author"
      onClick={(event) =>
        open({
          kind: "menu",
          anchor: event.currentTarget.getBoundingClientRect(),
          title: displayMemberName(m),
          content: (
            <div className="vc-stack">
              <small>真实姓名：{m.realName}</small>
              <p>{m.bio}</p>
              {m.status === "deactivated" && <strong>已停用</strong>}
            </div>
          ),
        })
      }
    >
      {displayMemberName(m)}
    </button>
  );
}
function Directory() {
  const { searchMembers } = useStudio();
  const [query, setQuery] = useState("");
  const people = searchMembers(query);
  return (
    <div className="vc-stack">
      <input
        type="search"
        placeholder="搜索显示名、真实姓名或拼音"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="vc-group">
        {people.map((m) => (
          <div className="vc-row" key={m.id}>
            <Avatar id={m.id} />
            <Author id={m.id} />
            <small className="vc-grow">{m.realName}</small>
            {m.orgAdmin && <small>组织管理员</small>}
          </div>
        ))}
        {!people.length && <small>未找到成员</small>}
      </div>
    </div>
  );
}
function Links() {
  const { state: s, dispatch } = useStudio();
  return (
    <div className="vc-stack">
      <form
        className="vc-stack"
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
          <input name="days" type="number" defaultValue="7" min="1" max="365" required />
        </label>
        <label>
          使用次数
          <input name="uses" type="number" min="1" placeholder="不限" />
        </label>
        <button className="vc-primary">生成邀请链接</button>
      </form>
      {[...s.invites].reverse().map((i) => (
        <div key={i.id}>
          <small>
            {i.note} 已使用 {i.usedCount} 次 ·{" "}
            {i.revoked
              ? "已撤销"
              : i.expired
                ? "已过期"
                : i.maxUses && i.usedCount >= i.maxUses
                  ? "已用尽"
                  : date(i.expiresAt) + " 到期"}
          </small>
          {!i.revoked && !i.expired && (!i.maxUses || i.usedCount < i.maxUses) && (
            <div className="vc-line">
              <input
                readOnly
                onFocus={(e) => e.target.select()}
                value={
                  location.origin +
                  "/?variant=C&invite=" +
                  encodeURIComponent(i.code) +
                  "#prototype/day-zero"
                }
              />
              <button onClick={() => dispatch({ type: "revoke-invite", inviteId: i.id })}>
                撤销
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
function Personal() {
  const { state: s, dispatch } = useStudio();
  return (
    <>
      <div className="vc-group">
        <div className="vc-row">
          <Avatar id={s.actorId} />
          <Author id={s.actorId} />
        </div>
        <div className="vc-row vc-wrap">
          <strong className="vc-grow">外观</strong>
          {(["system", "light", "dark"] as const).map((theme, i) => (
            <button
              key={theme}
              aria-pressed={s.theme === theme}
              onClick={() => dispatch({ type: "theme", theme })}
            >
              {["跟随系统", "浅色", "深色"][i]}
            </button>
          ))}
        </div>
      </div>
      <section className="vc-group vc-security">
        <h2>会话安全</h2>
        <div className="vc-wrap">
          <button onClick={() => dispatch({ type: "sign-out", scope: "current" })}>
            退出当前设备
          </button>
          <button onClick={() => dispatch({ type: "sign-out", scope: "all" })}>
            退出全部设备
          </button>
        </div>
      </section>
      <h2>我的帖子</h2>
      <Posts posts={s.posts.filter((p) => p.entries[0]?.authorId === s.actorId)} mine />
    </>
  );
}
function Activity() {
  const { catchUp, state: s, go, dispatch } = useStudio();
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
    <div className="vc-stack">
      {(["direct", "unread"] as const).map((kind) => {
        const items = catchUp.filter((i) => i.kind === kind);
        return (
          <section key={kind}>
            <h2>{kind === "direct" ? "直接协作" : "订阅未读"}</h2>
            <div className="vc-group">
              {!items.length && <small>没有未读消息</small>}
              {items.map((i) => {
                const post = s.posts.find((p) => p.id === i.postId);
                const entry = post?.entries.find((e) => e.id === i.entryId);
                if (!post || !entry) return null;
                return (
                  <button
                    className="vc-event"
                    key={entry.id}
                    onClick={() => {
                      dispatch({ type: "read", postId: post.id, seq: i.seq });
                      go({ space: i.spaceId, post: post.id, entry: entry.id });
                    }}
                  >
                    <span className="vc-pill vc-truncate">
                      {s.spaces.find((v) => v.id === i.spaceId)?.name}
                    </span>
                    <strong className="vc-truncate">{headline(post, s)}</strong>
                    <small className="vc-truncate">
                      {name(s, entry.authorId)} · #{i.seq}　{excerpt(entry, s)}
                    </small>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
      <h2 className="vc-muted">治理通知</h2>
      {!s.notices.length && <small>暂无治理通知</small>}
      {s.notices.map((n) => (
        <small key={n.id}>
          {date(n.at)} · {s.spaces.find((v) => v.id === n.spaceId)?.name} · {name(s, n.actorId)} ·{" "}
          {actions[n.action]} ·{" "}
          {
            { post: "帖子", entry: "楼层", file: "文件", folder: "文件夹", space: "空间" }[
              n.targetKind
            ]
          }
        </small>
      ))}
    </div>
  );
}

function Posts({ posts, mine = false }: { posts: Thread[]; mine?: boolean }) {
  const { state: s, room, go, open } = useStudio();
  const live = posts
    .filter((p) => p.status === "live")
    .sort(
      (a, b) =>
        (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) ||
        b.entries[0].createdAt.localeCompare(a.entries[0].createdAt),
    );
  if (!live.length)
    return (
      <div className="vc-empty">
        暂无帖子
        {!mine && !room.archived && (
          <button onClick={() => open({ title: "发新帖", content: <Composer /> })}>
            发布第一篇帖子
          </button>
        )}
      </div>
    );
  function renderPost(p: Thread) {
    const first = p.entries[0];
    const count = p.entries.filter((e) => e.seq > 1 && e.status === "live").length;
    const image = p.entries
      .filter((e) => e.status === "live")
      .flatMap((e) => e.blocks)
      .find((b) => b.kind === "attachment" && b.mimeType === "image/png");
    const data =
      image?.kind === "attachment" ? asset({ name: image.fileName, ...image }) : undefined;
    const snippet = opening(p, s);
    return (
      <article className="vc-post" key={p.id}>
        <Avatar id={first.authorId} />
        <div className="vc-grow">
          <div className="vc-line">
            {p.pinnedAt != null && <Pin className="vc-pin" aria-label="已置顶" />}
            <button
              className={p.title ? "vc-hit vc-truncate" : "vc-hit vc-untitled"}
              onClick={() => go({ space: p.spaceId, post: p.id })}
            >
              {headline(p, s)}
            </button>
            {p.locked && <small className="vc-locked">已锁定</small>}
          </div>
          {p.title && <div className="vc-snippet">{snippet}</div>}
          <div className="vc-meta">
            <Author id={first.authorId} />
            {first.createdAt && "· " + date(first.createdAt)}
            {count > 0 && (
              <span>
                <MessageSquare />
                {count} 条回复
              </span>
            )}
          </div>
        </div>
        {data && "url" in data && <img className="vc-thumb" src={data.url} alt="" />}
        <PostMenu post={p} />
      </article>
    );
  }
  const pinned = live.filter((p) => p.pinnedAt != null);
  const regular = live.filter((p) => p.pinnedAt == null);
  return (
    <div className="vc-posts">
      {pinned.length > 0 && (
        <section className="vc-post-group" aria-label="置顶帖子">
          {pinned.map(renderPost)}
        </section>
      )}
      {regular.length > 0 && (
        <section className="vc-post-group" aria-label="普通帖子">
          {regular.map(renderPost)}
        </section>
      )}
    </div>
  );
}
function PostMenu({ post: p }: { post: Thread }) {
  const { state: s, send } = useStudio();
  const manager = canManageSpace(p.spaceId, s);
  if (
    !canWriteSpace(p.spaceId, s) ||
    (!manager && !p.entries.every((e) => e.authorId === s.actorId))
  )
    return null;
  const full =
    p.pinnedAt == null &&
    s.posts.filter((x) => x.spaceId === p.spaceId && x.status === "live" && x.pinnedAt != null)
      .length >= 3;
  const postId = p.id;
  return (
    <More>
      {manager && (
        <>
          <button
            disabled={full}
            onClick={() => send({ type: p.pinnedAt != null ? "unpin" : "pin", postId })}
          >
            {p.pinnedAt != null ? "取消置顶" : full ? "置顶已达 3 篇上限" : "置顶"}
          </button>
          <button onClick={() => send({ type: p.locked ? "unlock" : "lock", postId })}>
            {p.locked ? "解锁" : "锁定"}
          </button>
        </>
      )}
      <button onClick={() => send({ type: "trash", postId })}>移入回收站</button>
    </More>
  );
}
function jump(id?: string) {
  if (id) document.getElementById("vc-" + id)?.scrollIntoView({ block: "center" });
}
const symbols: ReactionSymbol[] = ["👍", "👀", "❤️", "🎉", "🤔"];
function Discussion({ post: p }: { post: Thread }) {
  const { state: s, room, dispatch, send, open } = useStudio();
  const [order, setOrder] = useState<EntryOrderMode>("smart");
  const writable = !p.locked && !room.archived;
  const manager = canManageSpace(room.id, s) && !room.archived;
  return (
    <>
      {p.locked && (
        <p className="vc-note">
          <LockKeyhole />
          帖子已锁定，仍可复制附件。
        </p>
      )}
      <div className="vc-order">
        {(["asc", "desc", "smart"] as const).map((mode, i) => (
          <button key={mode} aria-current={mode === order} onClick={() => setOrder(mode)}>
            {["正序", "倒序", "智能归组"][i]}
          </button>
        ))}
      </div>
      {buildOrderedEntries(p, order).map((row) => {
        const e = row.entry;
        if (!e)
          return (
            <p className="vc-note" key={row.id} id={"vc-" + row.id}>
              {row.placeholder}
            </p>
          );
        const ids = { postId: p.id, entryId: e.id };
        const own = e.authorId === s.actorId;
        const parent = p.entries.find((other) => other.id === e.replyToEntryId);
        return (
          <article
            className={row.anchorId ? "vc-entry vc-child" : "vc-entry"}
            key={e.id}
            id={"vc-" + e.id}
          >
            <div className="vc-line">
              <Avatar id={e.authorId} />
              <Author id={e.authorId} />
              <small className="vc-grow">
                #{e.seq} · {date(e.createdAt)}
                {e.editedAt && " · 已编辑"}
              </small>
              {parent && (
                <button
                  onClick={() => jump(parent.id)}
                  disabled={parent.status !== "live" && order !== "smart"}
                >
                  回复 #{parent.seq}
                </button>
              )}
              {(manager || (own && writable)) && (
                <More>
                  {own && writable && (
                    <button
                      onClick={() =>
                        open({ title: "编辑", content: <Composer post={p} edit={e} /> })
                      }
                    >
                      编辑
                    </button>
                  )}
                  <button onClick={() => send({ type: "trash", ...ids })}>移入回收站</button>
                </More>
              )}
            </div>
            {e.blocks.map((b) =>
              b.kind === "prose" ? (
                <div key={b.id} className="vc-prose">
                  <Prose tokens={b.segments} post={p} />
                  {b.checklist?.map((i) => (
                    <label key={i.id}>
                      <input
                        type="checkbox"
                        checked={i.checked}
                        disabled={!own || !writable}
                        onChange={() => dispatch({ type: "check", ...ids, itemId: i.id })}
                      />
                      {i.text}
                    </label>
                  ))}
                </div>
              ) : b.kind === "attachment" ? (
                <Attachment key={b.id} block={b} post={p} entry={e} />
              ) : (
                <Reference key={b.id} block={b} />
              ),
            )}
            <div className="vc-reactions">
              {symbols.map((symbol) => (
                <button
                  key={symbol}
                  disabled={!writable}
                  aria-pressed={e.reactions[symbol].includes(s.actorId)}
                  onClick={() => dispatch({ type: "react", ...ids, symbol })}
                >
                  {symbol}
                  {e.reactions[symbol].length || ""}
                </button>
              ))}
              {writable && (
                <button
                  onClick={() =>
                    open({ title: "回复 #" + e.seq, content: <Composer post={p} reply={e} /> })
                  }
                >
                  回复
                </button>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}
function Prose({ tokens, post }: { tokens: Snapshot<InlineToken[]>; post: Thread }) {
  const source = tokens
    .map((t, i) => (typeof t === "string" ? t : "[引用](/vc-token/" + i + ")"))
    .join("");
  function safeLink(url: string, label: ReactNode) {
    return /^https?:\/\//i.test(url) ? (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    ) : (
      label
    );
  }
  return source.split(/(^(?:\|[^\n]+\|\n)\|[ :|-]+\|(?:\n\|[^\n]+\|)+)/gm).map((part, index) => {
    if (index % 2) {
      const [header, , ...rows] = part.split("\n").map((line) =>
        line
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      );
      return (
        <div className="vc-scroll" key={part}>
          <table>
            <thead>
              <tr>
                {header.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.join("|")}>
                  {row.map((c) => (
                    <td key={c}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return (
      <Markdown
        key={part + index}
        skipHtml
        components={{
          img: () => null,
          h1: "h3",
          h2: "h3",
          a: ({ href = "", children }) => {
            if (!href.startsWith("/vc-token/")) return safeLink(href, children);
            const t = tokens[Number(href.slice(10))];
            if (!t || typeof t === "string") return children;
            if (t.kind === "link") return safeLink(t.href, t.label);
            if (t.kind === "mention")
              return (
                <span className="vc-mention">
                  @<Author id={t.memberId} />
                </span>
              );
            const target = post.entries.find((e) => e.id === t.entryId);
            return target?.status === "live" ? (
              <button className="vc-inline" onClick={() => jump(target.id)}>
                #{target.seq}
              </button>
            ) : (
              <small>此内容不可用</small>
            );
          },
        }}
      >
        {part}
      </Markdown>
    );
  });
}
type RefBlock = Extract<Block, { kind: "reference" }>;
function Reference({ block }: { block: RefBlock }) {
  const { resolveReference, go, open } = useStudio();
  const target = resolveReference(block);
  if (!target) return <span className="vc-ref"><CircleOff />此内容不可用</span>;
  return (
    <button
      className="vc-ref"
      onClick={() =>
        "parentId" in target
          ? go({ space: target.spaceId, drive: true, folder: target.id })
          : open({ title: target.name, kind: "preview", content: <Preview media={target} /> })
      }
    >
      {"parentId" in target ? <Folder /> : target.mimeType === "image/png" ? <ImageIcon /> : <FileText />}
      <span className="vc-truncate">{target.name}</span>
    </button>
  );
}
type Media = { name: string; assetKey?: AssetKey; sizeBytes: number };
function asset(media: Media) {
  return media.assetKey ? assets[media.assetKey] : undefined;
}
function DownloadLink({ media }: { media: Media }) {
  const data = asset(media);
  return data && "url" in data ? (
    <a download={media.name} href={data.url}>
      <Download />
      下载
    </a>
  ) : (
    <button
      onClick={() => {
        const a = document.createElement("a");
        a.download = media.name + ".txt";
        a.href =
          "data:text/plain;charset=utf-8," +
          encodeURIComponent(
            [
              "原型文件信息",
              media.name,
              media.sizeBytes + " B",
              data && "pages" in data
                ? data.pages.map((p) => [p.heading, ...p.lines].join("\n")).join("\n")
                : "",
            ].join("\n"),
          );
        a.click();
      }}
      title="原型仅提供文件信息"
    >
      <Download />
      下载
    </button>
  );
}
function Preview({ media }: { media: Media }) {
  const data = asset(media);
  return (
    <div className="vc-stack">
      {data && "url" in data ? (
        <img src={data.url} alt={media.name} />
      ) : data && "pages" in data ? (
        <iframe
          title={media.name}
          sandbox=""
          srcDoc={
            '<!doctype html><meta charset="utf-8"><style>body{background:#eceff4;color:#181c24;font:16px/25px system-ui;margin:12px}article{padding:24px;min-height:220px;background:white;margin-bottom:12px}h3{font-size:16px}</style>' +
            data.pages
              .map(
                (p) => "<article><h3>" + p.heading + "</h3>" + p.lines.join("<br>") + "</article>",
              )
              .join("")
          }
        />
      ) : (
        <small>仅支持下载</small>
      )}
      <small>{Math.ceil(media.sizeBytes / 1024)} KB</small>
      <DownloadLink media={media} />
    </div>
  );
}
function Attachment({
  block: b,
  post,
  entry,
}: {
  block: Snapshot<AttachmentBlock>;
  post: Thread;
  entry: Row;
}) {
  const { state: s, open } = useStudio();
  const media = { ...b, name: b.fileName };
  const data = asset(media);
  const preview = () =>
    open({
      title: b.fileName,
      kind: data && "url" in data ? "lightbox" : "preview",
      content: <Preview media={media} />,
    });
  const destinations = s.spaces.filter((v) => canCopyAttachment(post.id, entry.id, b.id, v.id, s));
  return (
    <div className="vc-attachment">
      {data && "url" in data && (
        <button className="vc-image" onClick={preview}>
          <img src={data.url} alt={b.caption || b.fileName} />
        </button>
      )}
      <div className="vc-caption">
        {data && "url" in data ? (
          <span className="vc-truncate" title={b.fileName}>{b.caption || b.fileName}</span>
        ) : data && "pages" in data ? (
          <button onClick={preview} title={b.fileName}>
            <FileText />
            <span className="vc-truncate">{b.fileName}</span>
          </button>
        ) : (
          <span className="vc-truncate" title={b.fileName}>{b.fileName} · 仅下载</span>
        )}
        <DownloadLink media={media} />
        {!!destinations.length && (
          <button
            onClick={() =>
              open({
                title: "复制到网盘",
                content: (
                  <Copy spaces={destinations} postId={post.id} entryId={entry.id} blockId={b.id} />
                ),
              })
            }
          >
            复制到网盘
          </button>
        )}
      </div>
    </div>
  );
}
function Copy({
  spaces,
  ...ids
}: {
  spaces: Room[];
  postId: string;
  entryId: string;
  blockId: string;
}) {
  const { send } = useStudio();
  const [spaceId, setSpace] = useState(spaces[0].id);
  const [folderId, setFolder] = useState<string | null>(null);
  return (
    <div className="vc-stack">
      <select
        aria-label="目标空间"
        value={spaceId}
        onChange={(e) => {
          setSpace(e.target.value);
          setFolder(null);
        }}
      >
        {spaces.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
      <Tree spaceId={spaceId} current={folderId} select={setFolder} />
      <button
        className="vc-primary"
        onClick={() => send({ type: "copy", spaceId, folderId, ...ids })}
      >
        复制到此处
      </button>
    </div>
  );
}

const keys = Object.keys(assets) as AssetKey[];
function Composer({
  post,
  reply,
  edit,
  share,
}: {
  post?: Thread;
  reply?: Row;
  edit?: Row;
  share?: RefBlock;
}) {
  const { state: s, room, send, resolveReference, searchMembers } = useStudio();
  const [title, setTitle] = useState(edit?.seq === 1 ? (post?.title ?? "") : "");
  const initial = edit?.blocks.find((b) => b.kind === "prose");
  const [tokens, setTokens] = useState<InlineToken[]>(
    () => initial?.segments.map((t) => t) ?? [""],
  );
  const [blocks, setBlocks] = useState<Snapshot<Block>[]>(
    () => edit?.blocks.filter((b) => b !== initial) ?? (share ? [share] : []),
  );
  const [remove, setRemove] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [tasks, setTasks] = useState(initial?.checklist?.map((i) => i.text).join("\n") ?? "");
  const [check, setCheck] = useState(!!initial?.checklist);
  const [url, setUrl] = useState("");
  const [link, setLink] = useState(false);
  const [label, setLabel] = useState("");
  const [picker, setPicker] = useState(false);
  const [target, setTarget] = useState(room.id);
  const [cursor, setCursor] = useState({
    index: 0,
    pos: typeof tokens[0] === "string" ? tokens[0].length : 0,
  });
  const stalled =
    s.uploadStall &&
    blocks.some((b) => b.kind === "attachment" && !edit?.blocks.some((old) => old.id === b.id));
  const invalid = blocks.some((b) => b.kind === "reference" && !resolveReference(b));
  const hasText = tokens.some((t) => (typeof t === "string" ? t.trim() : true)) || tasks.trim();
  function insert(t: InlineToken) {
    const next = [...tokens];
    const text = next[cursor.index];
    if (typeof text === "string") {
      next.splice(cursor.index, 1, text.slice(0, cursor.pos), t, text.slice(cursor.pos));
      setCursor({ index: cursor.index + 2, pos: 0 });
    } else {
      next.push(t, "");
      setCursor({ index: next.length - 1, pos: 0 });
    }
    setTokens(next);
    setQuery(null);
    setLink(false);
  }
  function publish() {
    const output: Block[] = structuredClone(blocks) as Block[];
    if (hasText)
      output.unshift({
        kind: "prose",
        id: initial?.id ?? crypto.randomUUID(),
        segments: tokens,
        checklist: tasks
          .split("\n")
          .filter((t) => t.trim())
          .map((text) => ({
            text,
            id: crypto.randomUUID(),
            checked: initial?.checklist?.some((i) => i.text === text && i.checked) ?? false,
          })),
      });
    if (edit && post)
      send({
        type: "edit",
        entryId: edit.id,
        postId: post.id,
        title: title || null,
        blocks: output,
      });
    else if (post)
      send({ type: "reply", postId: post.id, replyToEntryId: reply?.id, blocks: output });
    else send({ type: "create-post", spaceId: room.id, title: title || null, blocks: output });
  }
  return (
    <div className="vc-stack">
      {(!post || edit?.seq === 1) && (
        <input
          placeholder="标题（选填）"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {tokens.map((t, i) =>
        typeof t === "string" ? (
          <textarea
            key={"text" + i}
            rows={i === 0 ? 5 : 2}
            placeholder="撰写正文，支持 Markdown"
            value={t}
            onSelect={(e) => setCursor({ index: i, pos: e.currentTarget.selectionStart })}
            onChange={(e) => {
              const value = e.target.value;
              setTokens(tokens.map((old, j) => (i === j ? value : old)));
              setCursor({ index: i, pos: e.target.selectionStart });
            }}
          />
        ) : (
          <button
            key={"token" + i}
            onClick={() => {
              setTokens(tokens.filter((_, j) => j !== i));
              setCursor({ index: 0, pos: 0 });
            }}
          >
            {t.kind === "mention"
              ? "@" + name(s, t.memberId)
              : t.kind === "link"
                ? t.label
                : "#" + post?.entries.find((e) => e.id === t.entryId)?.seq}
            <X />
          </button>
        ),
      )}
      <div className="vc-wrap">
        <button onClick={() => setQuery(query === null ? "" : null)}>@ 提及</button>
        <button onClick={() => setLink(!link)}>链接</button>
        <button onClick={() => setCheck(!check)}>清单</button>
        <button onClick={() => setPicker(!picker)}>引用网盘</button>
      </div>
      {query !== null && (
        <>
          <input placeholder="搜索成员" value={query} onChange={(e) => setQuery(e.target.value)} />
          {searchMembers(query).map((m) => (
            <button key={m.id} onClick={() => insert({ kind: "mention", memberId: m.id })}>
              {displayMemberName(m)} · {m.realName}
            </button>
          ))}
        </>
      )}
      {link && (
        <>
          <input placeholder="链接文字" value={label} onChange={(e) => setLabel(e.target.value)} />
          <input
            placeholder="https://"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button
            disabled={!/^https?:\/\//i.test(url) || !URL.canParse(url)}
            onClick={() => insert({ kind: "link", href: url, label: label || url })}
          >
            插入链接
          </button>
        </>
      )}
      {check && (
        <textarea value={tasks} onChange={(e) => setTasks(e.target.value)} placeholder="每行一项" />
      )}
      {post && (
        <select
          aria-label="引用楼层"
          value=""
          onChange={(e) => insert({ kind: "entry_ref", entryId: e.target.value })}
        >
          <option disabled value="">
            引用楼层
          </option>
          {post.entries
            .filter((e) => e.status === "live")
            .map((e) => (
              <option value={e.id} key={e.id}>
                #{e.seq} · {name(s, e.authorId)}
              </option>
            ))}
        </select>
      )}
      <select
        aria-label="添加附件"
        value=""
        onChange={(e) => {
          const assetKey = e.target.value as AssetKey;
          const { fileName, mimeType, sizeBytes } = assets[assetKey];
          setBlocks([
            ...blocks,
            {
              kind: "attachment",
              id: crypto.randomUUID(),
              assetKey,
              fileName,
              mimeType,
              sizeBytes,
            },
          ]);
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
      {picker && (
        <>
          <select aria-label="引用来源" value={target} onChange={(e) => setTarget(e.target.value)}>
            {s.spaces.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          {[...s.folders, ...s.files]
            .filter((f) => f.spaceId === target && f.status === "live")
            .map((f) => (
              <button
                key={f.id}
                onClick={() => {
                  setBlocks([
                    ...blocks,
                    {
                      ...reference("parentId" in f ? "folder" : "file", f.id),
                      id: crypto.randomUUID(),
                    },
                  ]);
                  setPicker(false);
                }}
              >
                {f.name}
              </button>
            ))}
        </>
      )}
      {blocks.map((b) => (
        <div className="vc-line" key={b.id}>
          <span className="vc-grow">
            {b.kind === "reference"
              ? (resolveReference(b)?.name ?? "此内容不可用")
              : b.kind === "attachment"
                ? b.fileName
                : "正文"}
          </span>
          {remove === b.id ? (
            <>
              <button onClick={() => setRemove("")}>取消</button>
              <button
                onClick={() => {
                  setBlocks(blocks.filter((x) => x.id !== b.id));
                  setRemove("");
                }}
              >
                确认移除
              </button>
            </>
          ) : (
            <button onClick={() => setRemove(b.id)}>移除</button>
          )}
        </div>
      ))}
      {stalled && <small>上传已暂停，请恢复上传或移除附件。</small>}
      {invalid && <small>请先移除不可用的引用。</small>}
      <button
        className="vc-primary"
        disabled={!!remove || invalid || stalled || (!hasText && !blocks.length)}
        onClick={publish}
      >
        {edit ? "保存" : "发布"}
      </button>
    </div>
  );
}
function Tree({
  spaceId,
  current,
  select,
  exclude,
}: {
  spaceId: string;
  current: string | null;
  select: (id: string | null) => void;
  exclude?: string;
}) {
  const { state: s } = useStudio();
  function branch(parent: string | null, level: number): ReactNode {
    return s.folders
      .filter(
        (f) =>
          f.spaceId === spaceId && f.status === "live" && f.parentId === parent && f.id !== exclude,
      )
      .map((f) => (
        <div key={f.id}>
          <button
            style={{ paddingLeft: 12 + level * 16 }}
            aria-current={current === f.id}
            onClick={() => select(f.id)}
          >
            <Folder />
            {f.name}
          </button>
          {branch(f.id, level + 1)}
        </div>
      ));
  }
  return (
    <div className="vc-branches">
      <button aria-current={!current} onClick={() => select(null)}>
        根目录
      </button>
      {branch(null, 0)}
    </div>
  );
}
function Drive({ folder }: { folder: string | null }) {
  const { state: s, room, go, open } = useStudio();
  const spaceId = room.id;
  const path: Snapshot<DriveFolder>[] = [];
  for (let id = folder; id; ) {
    const f = s.folders.find((f) => f.id === id);
    if (!f) break;
    path.unshift(f);
    id = f.parentId;
  }
  const visit = (id: string | null) => go({ space: spaceId, drive: true, folder: id });
  const items = [...s.folders, ...s.files].filter(
    (f) =>
      f.spaceId === spaceId &&
      f.status === "live" &&
      ("parentId" in f ? f.parentId : f.folderId) === folder,
  );
  const create = () => open({ title: "新建文件夹", content: <Naming folder={folder} /> });
  return (
    <>
      <div className="vc-path">
        <button
          className="vc-mobile"
          onClick={(e) =>
            open({
              title: "目录树",
              kind: "tree",
              anchor: e.currentTarget.getBoundingClientRect(),
              content: <Tree spaceId={spaceId} current={folder} select={visit} />,
            })
          }
        >
          目录树
          <ChevronDown />
        </button>
        <div className="vc-crumb">
          <button onClick={() => visit(null)}>根目录</button>
          {path.map((f) => (
            <button key={f.id} onClick={() => visit(f.id)}>
              /　{f.name}
            </button>
          ))}
        </div>
        {!room.archived && (
          <button aria-label="新建文件夹" title="新建文件夹" onClick={create}>
            <FolderPlus />
          </button>
        )}
      </div>
      <div className="vc-folders">
        {items.map(
          (f) =>
            "parentId" in f && (
              <article className="vc-folder" key={f.id}>
                <Folder />
                <div className="vc-grow">
                  <button className="vc-hit vc-truncate" onClick={() => visit(f.id)}>
                    {f.name}
                  </button>
                  <div className="vc-meta">
                    <Author id={f.createdBy} />
                  </div>
                </div>
                {!room.archived && <ItemMenu item={f} />}
              </article>
            ),
        )}
      </div>
      {items.some((f) => "folderId" in f) && (
        <section className="vc-files">
          <div className="vc-file-row vc-wide">
            <span>文件名</span>
            <span>上传者</span>
            <span>日期</span>
            <span>大小</span>
          </div>
          {items.map((f) => {
            if ("parentId" in f) return null;
            const data = asset(f);
            return (
              <article className="vc-file-row" key={f.id}>
                <button
                  className="vc-hit"
                  onClick={() =>
                    open({ title: f.name, kind: "preview", content: <Preview media={f} /> })
                  }
                >
                  {data && "url" in data ? <img src={data.url} alt="" /> : <FileText />}
                  <span className="vc-truncate">{f.name}</span>
                </button>
                <Author id={f.createdBy} />
                <small>{date(f.createdAt)}</small>
                <small>{Math.ceil(f.sizeBytes / 1024)} KB</small>
                {!room.archived && <ItemMenu item={f} />}
              </article>
            );
          })}
        </section>
      )}
      {!items.length && (
        <div className="vc-empty">
          这里还没有文件
          {!room.archived && (
            <div className="vc-line">
              <button onClick={create}>新建文件夹</button>
              <button
                onClick={() =>
                  open({ title: "上传文件", content: <UploadFiles folder={folder} /> })
                }
              >
                上传文件
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
function targetOf(f: Item) {
  return { targetId: f.id, targetKind: "parentId" in f ? ("folder" as const) : ("file" as const) };
}
function Naming({ item, folder }: { item?: Item; folder?: string | null }) {
  const { send, room } = useStudio();
  const [value, setValue] = useState(item?.name ?? "");
  return (
    <form
      className="vc-stack"
      onSubmit={(e) => {
        e.preventDefault();
        send(
          item
            ? { type: "rename", ...targetOf(item), name: value }
            : { type: "create-folder", spaceId: room.id, parentId: folder ?? null, name: value },
        );
      }}
    >
      <input
        aria-label="名称"
        placeholder="名称"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button className="vc-primary" disabled={!value.trim()}>
        保存
      </button>
    </form>
  );
}
function ItemMenu({ item: f }: { item: Item }) {
  const { state: s, open, send } = useStudio();
  const target = targetOf(f);
  const own = canManageSpace(f.spaceId, s) || s.actorId === f.createdBy;
  const allowed = !("parentId" in f) || canTrashFolderTree(f.id, s);
  return (
    <More>
      <button
        onClick={() =>
          open({
            title: "分享至新帖",
            content: <Composer share={reference(target.targetKind, f.id)} />,
          })
        }
      >
        分享至新帖
      </button>
      {"folderId" in f && <DownloadLink media={f} />}
      {own && (
        <>
          <button onClick={() => open({ title: "重命名", content: <Naming item={f} /> })}>
            重命名
          </button>
          <button
            onClick={() =>
              open({
                title: "移动到",
                content: (
                  <Tree
                    current={"parentId" in f ? f.parentId : f.folderId}
                    spaceId={f.spaceId}
                    exclude={f.id}
                    select={(parentId) => send({ type: "move", ...target, parentId })}
                  />
                ),
              })
            }
          >
            移动
          </button>
          <button disabled={!allowed} onClick={() => send({ type: "trash", ...target })}>
            移入回收站
          </button>
          {!allowed && <small>目录包含其他成员的内容，无法移入回收站。</small>}
        </>
      )}
    </More>
  );
}
function UploadFiles({ folder }: { folder: string | null }) {
  const { state: s, room, dispatch, open } = useStudio();
  const [key, setKey] = useState<AssetKey>(keys[0]);
  const [before, setBefore] = useState<string[] | null>(null);
  const added =
    before &&
    s.files.find(
      (f) =>
        !before.includes(f.id) &&
        f.folderId === folder &&
        f.spaceId === room.id &&
        f.assetKey === key,
    );
  return (
    <div className="vc-stack">
      {added ? (
        <>
          <p>已上传 {added.name}</p>
          <button
            className="vc-primary"
            onClick={() =>
              open({
                title: "分享至新帖",
                content: <Composer share={reference("file", added.id)} />,
              })
            }
          >
            分享至新帖
          </button>
        </>
      ) : (
        <>
          <select
            aria-label="选择文件"
            value={key}
            onChange={(e) => setKey(e.target.value as AssetKey)}
          >
            {keys.map((k) => (
              <option key={k} value={k}>
                {assets[k].fileName}
              </option>
            ))}
          </select>
          {s.uploadStall && <small>上传已暂停</small>}
          <button
            className="vc-primary"
            disabled={s.uploadStall}
            onClick={() => {
              setBefore(s.files.map((f) => f.id));
              dispatch({ type: "upload", spaceId: room.id, folderId: folder, assetKey: key });
            }}
          >
            上传
          </button>
        </>
      )}
    </div>
  );
}

function hasTrash(s: State, v: Room) {
  return [...s.posts, ...s.files, ...s.folders].some(
    (f) => f.spaceId === v.id && f.status === "trashed",
  );
}
function Manage() {
  const { room: v, state: s, open, dispatch, send, searchMembers } = useStudio();
  const [query, setQuery] = useState("");
  const manager = canManageSpace(v.id, s);
  const spaceId = v.id;
  const privateRoom = v.visibility === "private";
  return (
    <div className="vc-stack">
      {manager && (
        <>
          {!v.isCommons && (
            <>
              <button onClick={() => send({ type: v.archived ? "unarchive" : "archive", spaceId })}>
                {v.archived ? "取消归档" : "归档空间"}
              </button>
              {privateRoom ? (
                <>
                  <button disabled>转为开放空间</button>
                  <small>请先归档，再新建开放空间并复制所需文件。</small>
                </>
              ) : (
                !v.archived && (
                  <button onClick={() => open({ title: "转为私密空间", content: <Privatize /> })}>
                    转为私密空间
                  </button>
                )
              )}
            </>
          )}
          <h2>{privateRoom ? "管理成员" : "管理空间管理员"}</h2>
          <input
            type="search"
            placeholder="搜索成员"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {searchMembers(query).map((m) => {
            const admitted = v.memberIds.includes(m.id);
            const manages = v.managerIds.includes(m.id);
            if (privateRoom && v.archived && !admitted) return null;
            return (
              <div key={m.id} className="vc-line">
                <span className="vc-grow">
                  {displayMemberName(m)} · {m.realName}
                </span>
                <select
                  aria-label={m.realName + " 的权限"}
                  className="vc-role"
                  value={manages ? "manager" : admitted ? "member" : "remove"}
                  onChange={(e) => {
                    const role = e.target.value;
                    if (role === "manager" || role === "member" || role === "remove")
                      dispatch({ type: "membership", spaceId, memberId: m.id, role });
                  }}
                >
                  <option value="remove">
                    {privateRoom
                      ? admitted
                        ? "移除成员"
                        : "未加入"
                      : manages
                        ? "撤销管理"
                        : "普通成员"}
                  </option>
                  {privateRoom && (!v.archived || !manages) && (
                    <option value="member">{admitted ? "成员" : "添加成员"}</option>
                  )}
                  <option value="manager">空间管理员</option>
                </select>
              </div>
            );
          })}
        </>
      )}
      <h2>回收站</h2>
      {s.posts
        .filter((p) => p.spaceId === v.id)
        .map((p) =>
          p.status === "trashed" ? (
            <Trash key={p.id} label={headline(p, s)} action={{ type: "restore", postId: p.id }} />
          ) : (
            manager &&
            p.entries
              .filter((e) => e.status === "trashed")
              .map((e) => (
                <Trash
                  key={e.id}
                  label={headline(p, s) + " #" + e.seq}
                  action={{ type: "restore", postId: p.id, entryId: e.id }}
                />
              ))
          ),
        )}
      {[...s.folders, ...s.files]
        .filter((f) => f.spaceId === v.id && f.status === "trashed")
        .map((f) => (
          <Trash key={f.id} label={f.name} action={{ type: "restore", ...targetOf(f) }} />
        ))}
    </div>
  );
}
function Trash({
  label,
  action,
}: {
  label: string;
  action: Extract<Action, { type: "restore" | "trash" | "purge" | "rename" | "move" }>;
}) {
  const { state: s, room, dispatch } = useStudio();
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="vc-line">
      <span className="vc-grow">{label}</span>
      {!room.archived && (
        <>
          <button onClick={() => (confirm ? setConfirm(false) : dispatch(action))}>
            {confirm ? "取消" : "恢复"}
          </button>
          {canManageSpace(room.id, s) && (
            <button
              onClick={() => (confirm ? dispatch({ ...action, type: "purge" }) : setConfirm(true))}
            >
              {confirm ? "确认清除" : "永久清除"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
function Privatize() {
  const { state: s, room: v, send, searchMembers } = useStudio();
  const [roles, setRoles] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (v.managerIds.length ? v.managerIds : [s.actorId]).map((id) => [id, "manager"]),
    ),
  );
  const people = searchMembers("");
  const memberIds = people.filter((m) => roles[m.id] && roles[m.id] !== "none").map((m) => m.id);
  const managerIds = memberIds.filter((id) => roles[id] === "manager");
  const contributors = new Set([
    ...s.posts.filter((p) => p.spaceId === v.id).flatMap((p) => p.entries.map((e) => e.authorId)),
    ...[...s.folders, ...s.files].filter((f) => f.spaceId === v.id).map((f) => f.createdBy),
  ]);
  const excluded = people.filter((m) => contributors.has(m.id) && !memberIds.includes(m.id));
  return (
    <div className="vc-stack">
      {people.map((m) => (
        <label key={m.id} className="vc-line">
          <span className="vc-grow">
            {displayMemberName(m)} · {m.realName}
          </span>
          <select
            className="vc-role"
            value={roles[m.id] ?? "none"}
            onChange={(e) => setRoles({ ...roles, [m.id]: e.target.value })}
          >
            <option value="none">不加入</option>
            <option value="member">成员</option>
            <option value="manager">空间管理员</option>
          </select>
        </label>
      ))}
      <small>未入选成员将失去访问权。转为私密后不能直接转回开放。</small>
      {!!excluded.length && (
        <p className="vc-note">
          以下贡献者将失去访问权：{excluded.map((m) => m.realName).join("、")}
        </p>
      )}
      {!managerIds.length && <small>请至少选择一名空间管理员。</small>}
      <button
        disabled={!managerIds.length}
        className="vc-primary"
        onClick={() =>
          send({ type: "visibility", spaceId: v.id, visibility: "private", memberIds, managerIds })
        }
      >
        确认转为私密
      </button>
    </div>
  );
}
