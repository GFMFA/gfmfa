import {
  ArrowLeft,
  Bell,
  ChevronDown,
  Grid2X2,
  Hash,
  LockKeyhole,
  PenLine,
  Plus,
  Upload,
  Users,
  X,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Avatar } from "./b/Common.tsx";
import { Composer, Create } from "./b/Composer.tsx";
import { Attachment, Drive, Inspect, UploadForm } from "./b/Drive.tsx";
import { by, type Panel, Paper, type Props, useDesk, usePaper } from "./b/desk.ts";
import { Activity, Manage } from "./b/Governance.tsx";
import { Invite, Links, People, Personal, Profile } from "./b/Members.tsx";
import { Posts, Reader } from "./b/Posts.tsx";
import "./variant-b.css";
import "./b/content.css";
import "./b/responsive.css";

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
