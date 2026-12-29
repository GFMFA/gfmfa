import { useEffect, useState } from "react";
import type { Start } from "../index.ts";
import { useLoad } from "./api.ts";
import { FirstLoad, Popover, Unavailable } from "./Controls.tsx";
import { Mark } from "./Mark.tsx";
import { onDemand, Page } from "./Page.tsx";
import { SpaceIcon, SpacePage, Spaces } from "./Spaces.tsx";
import { type Summary, spacePath, VisibleSpaces } from "./scope.ts";
import { deviceStorage, useSession } from "./session.ts";
import "./shell.css";
import "./controls.css";
import "./lists.css";
import "./reading.css";

type Home = NonNullable<Start["home"]>;
const navigation = performance.getEntriesByType("navigation")[0] as
  | PerformanceNavigationTiming
  | undefined;
const activity = onDemand(() => import("./Activity.tsx"), "activity");
const directory = onDemand(() => import("./Directory.tsx"), "people");
const personal = onDemand(
  () => import("./Personal.tsx"),
  location.pathname === "/me" ? "settings" : "rows",
);
const administration = onDemand(() => import("./Administration.tsx"), "settings");

function Links({
  path,
  spaces,
  fold = false,
}: {
  path: string;
  spaces: Summary[];
  fold?: boolean;
}) {
  function tint(rail: HTMLElement, target: EventTarget | null) {
    const link = target instanceof Element ? target.closest("a") : null;
    if (!link || link.hasAttribute("aria-current")) {
      rail.style.removeProperty("--tint-visible");
      return;
    }
    rail.style.setProperty("--tint-top", `${link.offsetTop}px`);
    rail.style.setProperty("--tint-height", `${link.offsetHeight}px`);
    rail.style.setProperty("--tint-visible", "1");
  }
  return (
    <nav
      aria-label="常用空间"
      onPointerOver={(e) => {
        if (e.pointerType !== "touch") tint(e.currentTarget, e.target);
      }}
      onPointerLeave={(e) => tint(e.currentTarget, null)}
      onFocus={(e) => {
        if (e.target.matches(":focus-visible")) tint(e.currentTarget, e.target);
      }}
      onBlur={(e) => tint(e.currentTarget, null)}
    >
      {spaces
        .filter((s) => s.following && !s.archived)
        .map((s) => (
          <a
            key={s.id}
            aria-current={path === spacePath(s.id) ? "page" : undefined}
            href={spacePath(s.id)}
            title={fold ? s.name : undefined}
            aria-label={s.name}
          >
            {fold && !s.commons ? (
              <span>{Array.from(s.name).slice(0, 2).join("")}</span>
            ) : (
              <>
                <SpaceIcon space={s} />
                {!fold && <span>{s.name}</span>}
              </>
            )}
          </a>
        ))}
      <a
        aria-current={path === "/spaces" ? "page" : undefined}
        href="/spaces"
        aria-label="全部空间"
        title={fold ? "全部空间" : undefined}
      >
        <SpaceIcon />
        {!fold && "全部空间"}
      </a>
    </nav>
  );
}

function Rail({ path, spaces }: { path: string; spaces: Summary[] }) {
  const [fold, setFold] = useState(
    () => deviceStorage(() => localStorage.getItem("rail")) === "fold",
  );
  return (
    <aside className={`panel rail${fold ? " folded" : ""}`}>
      <div className="row muted">
        {!fold && <span>常用空间</span>}
        <button
          type="button"
          aria-expanded={!fold}
          onClick={() => {
            deviceStorage(() => localStorage.setItem("rail", fold ? "normal" : "fold"));
            setFold(!fold);
          }}
        >
          {fold ? "展开" : "收起"}
        </button>
      </div>
      <Links key={String(fold)} fold={fold} spaces={spaces} path={path} />
    </aside>
  );
}

function Attention() {
  const { data: count, reload } = useLoad("unread", {});
  useEffect(() => {
    window.addEventListener("hq-refresh", reload);
    window.addEventListener("hq-attention", reload);
    return () => {
      window.removeEventListener("hq-refresh", reload);
      window.removeEventListener("hq-attention", reload);
    };
  }, [reload]);
  return (
    <a
      className="end attention"
      href="/activity"
      aria-current={location.pathname === "/activity" ? "page" : undefined}
      aria-label={count ? `动态，${count} 条未读` : "动态"}
    >
      动态{count ? <span className="unread">{count > 99 ? "99+" : count}</span> : null}
    </a>
  );
}

export default function Shell({
  name,
  mark,
  home,
  reading,
}: {
  name: string;
  mark?: string;
  home: Home;
  reading?: typeof import("./Reader.tsx").default;
}) {
  const path = location.pathname;
  const [spaces, setSpaces] = useState(home.spaces);
  const update = (changed: Summary) =>
    setSpaces((previous) => previous.map((s) => (s.id === changed.id ? changed : s)));
  const [me, setMe] = useState(home.me);
  useSession(home, setSpaces, setMe);
  const space = spaces.find((s) => path === spacePath(s.id));
  const display = me.displayName || me.realName;
  function content() {
    if (path === "/activity") return <Page source={activity} params={{ spaces }} />;
    if (path === "/members") return <Page source={directory} params={{ orgAdmin: me.orgAdmin }} />;
    if (path === "/me" || path === "/me/posts")
      return <Page source={personal} params={{ me, spaces, update: setMe }} />;
    if (path === "/admin" && me.orgAdmin)
      return <Page source={administration} params={{ self: me.id }} />;
    if (path === "/spaces") return <Spaces spaces={spaces} update={update} />;
    if (space) return <SpacePage me={me.id} space={space} update={update} reader={reading} />;
    return <Unavailable />;
  }
  return (
    <div className="shell">
      <header className="top">
        <div className="frame row destinations">
          <a className="brand" href="/">
            <Mark path={mark} />
            <strong>{name}</strong>
          </a>
          {space && <span className="context">{space.name}</span>}
          <Popover
            label={space ? `空间，${space.name}` : "空间"}
            caption={<span>{space?.name ?? "空间"}</span>}
            className="phone"
          >
            <Links spaces={spaces} path={path} />
          </Popover>
          <Attention />
          <a
            className="members"
            href="/members"
            aria-current={
              path === "/members"
                ? "page"
                : path === "/admin" && me.orgAdmin
                  ? "location"
                  : undefined
            }
          >
            成员
          </a>
          <a
            href="/me"
            aria-current={path === "/me" ? "page" : path === "/me/posts" ? "location" : undefined}
            className="personal"
            aria-label={`个人，${display}`}
          >
            <span className="cap">{display}</span>
          </a>
        </div>
      </header>
      <div className="frame workspace">
        <div className="points" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
        <Rail path={path} spaces={spaces} />
        <main className="panel sheet">
          <FirstLoad opened={navigation?.responseEnd ?? null}>
            <VisibleSpaces.Provider value={spaces}>{content()}</VisibleSpaces.Provider>
          </FirstLoad>
        </main>
      </div>
    </div>
  );
}
