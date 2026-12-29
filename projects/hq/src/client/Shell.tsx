import { useEffect, useState } from "react";
import type { Start } from "../index.ts";
import { call } from "./api.ts";
import { FirstLoad, Popover, Unavailable } from "./Controls.tsx";
import { onDemand, Page } from "./Page.tsx";
import { Avatar } from "./Profiles.tsx";
import { useLocation } from "./router.ts";
import { SpaceIcon, SpacePage, Spaces } from "./Spaces.tsx";
import { deviceStorage, useSession } from "./session.ts";
import {
  CurrentMember,
  glideHandlers,
  Mark,
  type Summary,
  spacePath,
  VisibleSpaces,
} from "./ui.tsx";
import "./shell.css";
import "./controls.css";

type Home = NonNullable<Start["home"]>;
const navigation = performance.getEntriesByType("navigation")[0] as
  | PerformanceNavigationTiming
  | undefined;
const activity = onDemand(() => import("./Activity.tsx"), "activity");
const directory = onDemand(() => import("./Directory.tsx"), "people");
const personal = onDemand(() => import("./Personal.tsx"), "settings");
const myPosts = onDemand(() => import("./Personal.tsx"), "rows");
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
  const glide = glideHandlers("a", { skip: "[aria-current]" });
  return (
    <nav aria-label="常用空间" className="glide-y" {...glide}>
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

function Attention({
  path,
  count,
  setCount,
}: {
  path: string;
  count: number;
  setCount: (n: number) => void;
}) {
  useEffect(() => {
    const onCount = (e: Event) => {
      const value = (e as CustomEvent<number>).detail;
      if (typeof value === "number") setCount(value);
    };
    const onAttention = () => {
      // Unread count updates arrive via X-HQ-Unread + X-HQ-Rev monotonic headers in call().
      call("unread", {}).catch(() => {});
    };
    window.addEventListener("hq-unread", onCount);
    window.addEventListener("hq-attention", onAttention);
    return () => {
      window.removeEventListener("hq-unread", onCount);
      window.removeEventListener("hq-attention", onAttention);
    };
  }, [setCount]);
  return (
    <a
      className="end attention"
      href="/activity"
      aria-current={path === "/activity" ? "page" : undefined}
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
  const loc = useLocation();
  const path = loc.pathname;
  const [spaces, setSpaces] = useState(home.spaces);
  const update = (changed: Summary) =>
    setSpaces((previous) => previous.map((s) => (s.id === changed.id ? changed : s)));
  const [me, setMe] = useState(home.me);
  const [unread, setUnread] = useState(home.unread);
  const refresh = useSession(home, setSpaces, setMe);
  const space = spaces.find((s) => path === spacePath(s.id));
  const display = me.displayName || me.realName;
  const topGlide = glideHandlers("a[href]:not(.brand, .personal)");
  function content() {
    if (path === "/activity") return <Page source={activity} params={{ spaces }} />;
    if (path === "/members") return <Page source={directory} params={{ orgAdmin: me.orgAdmin }} />;
    if (path === "/me" || path === "/me/posts")
      return (
        <Page source={path === "/me" ? personal : myPosts} params={{ me, spaces, update: setMe }} />
      );
    if (path === "/admin" && me.orgAdmin)
      return <Page source={administration} params={{ self: me.id }} />;
    if (path === "/spaces") return <Spaces spaces={spaces} update={update} refresh={refresh} />;
    if (space)
      return <SpacePage key={space.id} me={me.id} space={space} update={update} reader={reading} />;
    return <Unavailable />;
  }
  return (
    <div className="shell">
      <header className="top">
        <div className="frame row destinations glide-x" {...topGlide}>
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
          <Attention path={path} count={unread} setCount={setUnread} />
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
            <span className="cap row personal-chip">
              <span className="personal-avatar" aria-hidden="true">
                <Avatar id={me.avatar} name={display} />
              </span>
              <span className="personal-name">{display}</span>
            </span>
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
            <CurrentMember.Provider value={me}>
              <VisibleSpaces.Provider value={spaces}>{content()}</VisibleSpaces.Provider>
            </CurrentMember.Provider>
          </FirstLoad>
        </main>
      </div>
    </div>
  );
}
