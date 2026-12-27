// Day-0 prototype: one inset workspace, edge-to-edge on phones.
import { ArrowLeft, Bell, ChevronDown, Ellipsis, Plus, Users, X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { displayMemberName as nameOf } from "../store.ts";
import { type Action, canManageSpace, type PrototypeController } from "../types.ts";
import { Composer } from "./a/Composer.tsx";
import { Copy, Details, Drive, MediaView, Upload } from "./a/Drive.tsx";
import { Governance } from "./a/Governance.tsx";
import { initial, Person } from "./a/Identity.tsx";
import { Account, Activity, Directory, Invitations, Invite } from "./a/Members.tsx";
import { jump, Posts, Reading, Spaces, symbols } from "./a/Posts.tsx";
import {
  Context,
  type Page,
  type Panel,
  type Route,
  type Tab,
  type Thread,
  useUI,
} from "./a/workspace.ts";
import "./variant-a.css";
import "./a/content.css";
import "./a/overlays-responsive.css";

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
