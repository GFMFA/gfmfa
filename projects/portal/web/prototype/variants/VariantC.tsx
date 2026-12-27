import {
  ArrowLeft,
  Bell,
  ChevronDown,
  ChevronRight,
  Grid2X2,
  Hash,
  LockKeyhole,
  Plus,
  Users,
  X,
} from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { type Action, canManageSpace, type PrototypeController } from "../types.ts";
import { Composer } from "./c/Composer.tsx";
import { Drive, UploadFiles } from "./c/Drive.tsx";
import { hasTrash, Manage } from "./c/Manage.tsx";
import { Activity, Directory, Invite, Links, Personal } from "./c/Members.tsx";
import { Discussion, jump, PostMenu, Posts } from "./c/Posts.tsx";
import {
  Avatar,
  Context,
  name,
  type Panel,
  type Room,
  type Route,
  type Thread,
  useStudio,
} from "./c/studio.tsx";
import { Tree } from "./c/Tree.tsx";
import "./variant-c.css";
import "./c/content.css";
import "./c/overlays-responsive.css";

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
const destinations = ["动态", "成员", "我的"] as const;
function useWorkspaceRoute(s: PrototypeController["state"]) {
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
  return { route, setRoute, panel, setPanel, close };
}
function Workspace({ ctrl }: { ctrl: PrototypeController }) {
  const { state: s, dispatch } = ctrl;
  const { route, setRoute, panel, setPanel, close } = useWorkspaceRoute(s);
  const room = s.spaces.find((v) => v.id === route.space) ?? s.spaces.find((v) => v.isCommons);
  if (!room) return null;
  const page = route.page ?? "空间";
  const post = s.posts.find(
    (p) => p.spaceId === room.id && p.id === route.post && p.status === "live",
  );
  const home = page === "空间";
  const drive = home && route.drive;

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
  const back = () => go({ space: room.id });
  const reply = () => setPanel({ title: "回复", content: <Composer post={post} /> });
  return (
    <Context.Provider value={ctx}>
      <div inert={!!panel}>
        <header className="vc-top">
          <div className="vc-top-inner">
            <button type="button" className="vc-brand vc-wide" onClick={() => go({})}>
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
                <button type="button" onClick={back}>
                  <ArrowLeft />
                  <span className="vc-truncate">返回 {room.name}</span>
                </button>
              ) : (
                <button type="button" onClick={spaces} aria-label={"切换空间：" + room.name}>
                  <span className="vc-truncate">{room.name}</span>
                  <ChevronDown />
                </button>
              )}
            </div>
            <UtilityNav page={page} />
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
            {!post && <PageHeading page={page} back={back} />}
            {home && !post && (
              <nav className="vc-tabs">
                <button type="button" aria-current={!drive} onClick={back}>
                  帖子
                </button>
                <button
                  type="button"
                  aria-current={!!drive}
                  onClick={() => go({ space: room.id, drive: true })}
                >
                  网盘
                </button>
                {(manager || hasTrash(s, room)) && (
                  <button
                    type="button"
                    onClick={() => setPanel({ title: "管理", content: <Manage /> })}
                  >
                    管理
                  </button>
                )}
                <div className="vc-action">
                  <PageAction page={page} drive={drive} folder={folder} />
                </div>
              </nav>
            )}
            {home && room.archived && (
              <p className="vc-note">空间已归档，仅供阅读。可将附件复制到其他可写空间。</p>
            )}
            {!home ? (
              <Utility page={page} />
            ) : post ? (
              <Reading post={post} back={back} reply={reply} />
            ) : drive ? (
              <Drive folder={folder} />
            ) : (
              <Posts posts={s.posts.filter((p) => p.spaceId === room.id)} />
            )}
          </main>
        </div>
        {post && !room.archived && !post.locked && (
          <div className="vc-dock vc-mobile">
            <button type="button" className="vc-reply" onClick={reply}>
              写一条回复…
            </button>
          </div>
        )}
      </div>
      {panel && <Overlay panel={panel} key={panel.title} />}
    </Context.Provider>
  );
}
type Page = NonNullable<Route["page"]>;
function UtilityNav({ page }: { page: Page }) {
  const { state: s, room, go, catchUp } = useStudio();
  const utilities = destinations.map((label) => (
    <button
      type="button"
      key={label}
      aria-label={label}
      title={label}
      aria-pressed={page === label}
      onClick={() => go({ page: label, space: room.id })}
    >
      {label === "我的" ? <Avatar id={s.actorId} /> : label === "动态" ? <Bell /> : <Users />}
      <span className="vc-wide">{label === "我的" ? name(s, s.actorId) : label}</span>
      {label === "动态" && catchUp.length > 0 && <span className="vc-badge">{catchUp.length}</span>}
    </button>
  ));

  return <nav className="vc-tools">{utilities}</nav>;
}
function Reading({ post, back, reply }: { post: Thread; back: () => void; reply: () => void }) {
  const { room, state: s } = useStudio();
  return (
    <section className="vc-reading">
      <div className="vc-line">
        <button type="button" className="vc-grow vc-wide" onClick={back}>
          <ArrowLeft />
          返回列表
        </button>
        <PostMenu post={post} />
      </div>
      {post.title && <h1>{post.title}</h1>}
      <Discussion post={post} />
      {!room.archived && !post.locked && (
        <button type="button" className="vc-reply vc-wide" onClick={reply}>
          <Avatar id={s.actorId} />
          写一条回复…
        </button>
      )}
    </section>
  );
}
function PageAction({
  page,
  drive,
  folder,
}: {
  page: Page;
  drive?: boolean;
  folder?: string | null;
}) {
  const ctrl = useStudio();
  const { room, open: setPanel, dispatch } = ctrl;
  const home = page === "空间";
  return home && !room.archived ? (
    drive ? (
      <button
        type="button"
        className="vc-primary"
        onClick={() =>
          setPanel({ title: "上传文件", content: <UploadFiles folder={folder ?? null} /> })
        }
      >
        <Plus />
        上传<span className="vc-wide">文件</span>
      </button>
    ) : (
      <button
        type="button"
        className="vc-primary"
        onClick={() => setPanel({ title: "发新帖", content: <Composer /> })}
      >
        <Plus />
        发新帖
      </button>
    )
  ) : page === "成员" && ctrl.actor?.orgAdmin ? (
    <button
      type="button"
      className="vc-primary"
      onClick={() => setPanel({ title: "邀请成员", content: <Links /> })}
    >
      邀请成员
    </button>
  ) : page === "全部空间" ? (
    <button
      type="button"
      className="vc-primary"
      onClick={() => setPanel({ title: "新建空间", content: <NewSpace /> })}
    >
      新建空间
    </button>
  ) : page === "动态" ? (
    <button
      type="button"
      className="vc-inline"
      disabled={!ctrl.catchUp.length}
      onClick={markAllRead}
    >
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
}
function PageHeading({ page, back }: { page: Page; back: () => void }) {
  const { room, state: s, go } = useStudio();
  const home = page === "空间";
  const members = s.members.filter(
    (m) => m.status === "active" && (room.visibility === "open" || room.memberIds.includes(m.id)),
  );

  return (
    <div className={home ? "vc-heading vc-wide" : "vc-heading"}>
      {!home && (
        <button type="button" className="vc-wide" onClick={back} aria-label="返回空间">
          <ArrowLeft />
        </button>
      )}
      <div className="vc-grow">
        <h1>{home ? room.name : page}</h1>
        {home && (
          <p className="vc-muted">
            {room.isCommons
              ? "与所有成员分享近况、提问和讨论。"
              : room.visibility === "private"
                ? "仅空间成员可见。"
                : "向所有成员开放。"}
          </p>
        )}
      </div>
      {home ? (
        <button
          type="button"
          className="vc-members"
          onClick={() => go({ page: "成员", space: room.id })}
        >
          {members.slice(0, 3).map((m) => (
            <Avatar key={m.id} id={m.id} />
          ))}
          {members.length} 位成员
        </button>
      ) : (
        <PageAction page={page} />
      )}
    </div>
  );
}
function Utility({ page }: { page: Page }) {
  return (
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
  );
}
function Overlay({ panel }: { panel: Panel }) {
  const { close } = useStudio();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    box.current?.focus();
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("keydown", handleEscape);
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [close]);
  const a = panel.anchor;
  return (
    <div
      className={"vc-layer vc-" + (panel.kind ?? "sheet")}
      style={
        a
          ? ({
              "--vc-left": `${Math.max(12, Math.min(innerWidth - 312, a.right - 288))}px`,
              "--vc-top": `${Math.max(12, Math.min(innerHeight - 420, a.bottom + 6))}px`,
            } as CSSProperties)
          : undefined
      }
    >
      <button type="button" className="vc-scrim" tabIndex={-1} aria-label="取消" onClick={close} />
      <div className="vc-panel" role="dialog" aria-label={panel.title} ref={box} tabIndex={-1}>
        <div className="vc-bar">
          <strong className="vc-grow">{panel.title}</strong>
          <button type="button" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {panel.content}
      </div>
    </div>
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
          type="button"
          className="vc-grow"
          aria-current={!all && room.id === v.id}
          onClick={() => go({ space: v.id })}
        >
          {v.visibility === "open" ? <Hash /> : <LockKeyhole aria-label="私密" />}
          <span className="vc-truncate">{v.name}</span>
        </button>
        {all && !v.isCommons && !v.archived && v.visibility === "open" && (
          <button type="button" onClick={() => dispatch({ type: "subscribe", spaceId: v.id })}>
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
          <button
            type="button"
            className="vc-all"
            onClick={() => go({ page: "全部空间", space: room.id })}
          >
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
      <button type="submit" className="vc-primary">
        创建
      </button>
    </form>
  );
}
