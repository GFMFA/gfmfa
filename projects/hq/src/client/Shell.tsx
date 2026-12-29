import { lazy, Suspense, useEffect, useState } from "react";
import type { Start } from "../index.ts";
import { mark } from "../mark.ts";
import { useLoad } from "./api.ts";
import { Popover } from "./Controls.tsx";
import { SpacePage, Spaces } from "./Spaces.tsx";
import { type Summary, spacePath, VisibleSpaces } from "./scope.ts";
import { deviceStorage, useSession } from "./session.ts";
import "./shell.css";
import "./reading.css";

type Home = NonNullable<Start["home"]>;
const Activity = lazy(() => import("./Activity.tsx"));
const Directory = lazy(() => import("./Directory.tsx"));
const Personal = lazy(() => import("./Personal.tsx"));
const Administration = lazy(() => import("./Administration.tsx"));

function Mark() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="18"
      height="18"
      fill="currentColor"
      className="mark"
      aria-hidden="true"
    >
      <path d={mark} />
    </svg>
  );
}
function Icon({ name }: { name: "commons" | "all" | "private" | "open" }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        d={
          name === "private"
            ? "M3 7h10v8H3zM5 7V5a3 3 0 0 1 6 0v2"
            : name === "open"
              ? "M2 2h12v12H2zM6 2v12"
              : name === "commons"
                ? "M1 8 8 2l7 6M3 6v8h10V6"
                : "M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z"
        }
      />
    </svg>
  );
}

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
            title={s.name}
            aria-label={s.name}
          >
            <Icon name={s.commons ? "commons" : s.private ? "private" : "open"} />
            {!fold && <span>{s.name}</span>}
          </a>
        ))}
      <a aria-current={path === "/spaces" ? "page" : undefined} href="/spaces" title="全部空间">
        <Icon name="all" />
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
      aria-label={count ? `动态，${count} 条未读` : "动态"}
    >
      动态{count ? <span className="pin">{count > 99 ? "99+" : count}</span> : null}
    </a>
  );
}

export default function Shell({
  name,
  home,
  reading,
}: {
  name: string;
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
  const personal = me.displayName || me.realName;
  return (
    <div className="shell">
      <header className="top">
        <div className="frame row">
          <a className="brand" href="/">
            <Mark />
            <strong>{name}</strong>
          </a>
          {space && <span className="context">{space.name}</span>}
          <Popover label="空间" className="cap phone">
            <Links spaces={spaces} path={path} />
          </Popover>
          <Attention />
          <a href="/members">成员</a>
          <a href="/me" className="cap" aria-label={`个人，${personal}`}>
            <span>{personal}</span>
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
          <VisibleSpaces.Provider value={spaces}>
            <Suspense>
              {path === "/activity" ? (
                <Activity spaces={spaces} />
              ) : path === "/members" ? (
                <Directory orgAdmin={me.orgAdmin} />
              ) : path === "/me" || path === "/me/posts" ? (
                <Personal me={me} spaces={spaces} update={setMe} />
              ) : path === "/admin" && me.orgAdmin ? (
                <Administration self={me.id} />
              ) : path === "/spaces" ? (
                <Spaces spaces={spaces} update={update} />
              ) : space ? (
                <SpacePage me={me.id} space={space} update={update} reader={reading} />
              ) : (
                <h2>此内容不可用</h2>
              )}
            </Suspense>
          </VisibleSpaces.Provider>
        </main>
      </div>
    </div>
  );
}
