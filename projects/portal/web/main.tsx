import "@fontsource-variable/dm-sans";
import "./style.css";
import { CircleDot, Columns3, FolderArchive, MessageSquareText, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Boards } from "./boards.tsx";
import { Files } from "./files.tsx";
import { DirectoryPage, Profile } from "./people.tsx";
import {
  Avatar,
  api,
  Field,
  Form,
  github,
  go,
  Loading,
  language,
  type Person,
  run,
  t,
  taxonomy,
} from "./shared.tsx";
import { Threads } from "./threads.tsx";

const links = [
  ["discussions", "Discussions", MessageSquareText],
  ["issues", "Issues", CircleDot],
  ["boards", "Boards", Columns3],
  ["files", "Library", FolderArchive],
  ["members", "Members", Users],
] as const;

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="1.5" y="1.5" width="4.5" height="11" rx="1" fill="currentColor" />
        <rect x="8" y="1.5" width="4.5" height="5" rx="1" fill="currentColor" opacity="0.7" />
        <rect x="8" y="8.5" width="4.5" height="4" rx="1" fill="currentColor" />
      </svg>
    </span>
  );
}

function loginState() {
  const hash = location.hash;
  const params = new URLSearchParams(hash.slice(1));
  return {
    hash,
    invite: params.get("invite") ?? "",
    email: params.get("email") ?? "",
    link: params.get("link"),
    mode: params.get("mode"),
  };
}

function Login() {
  const [state, set] = useState(loginState);
  const { hash, invite, email, link, mode } = state;
  useEffect(() => {
    const change = () => set(loginState());
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  const activation = !!invite || (!!link && !!email && mode !== "login");
  useEffect(() => {
    if (!link || !email || mode !== "login") return;
    history.replaceState(null, "", "/");
    set(loginState());
    run(async () => {
      await api("/auth/verify", { link, email });
      location.reload();
    });
  }, [link, email, mode]);

  return (
    <div className="login-shell">
      <section className="login-brand">
        <div>
          <div className="login-logo">
            <BrandMark />
            <h1>Portal</h1>
          </div>
          <p>
            {t("Discussions, issues, project boards, and shared library for organization members.")}
          </p>
        </div>
      </section>
      <main className="login-panel">
        <Form
          key={hash}
          submit={async (form) => {
            const data = Object.fromEntries([...form].filter(([, value]) => value !== ""));
            if (!email) {
              await api("/auth/start", { email: data.email, invite });
              set((current) =>
                current === state ? { ...state, email: String(data.email) } : current,
              );
            } else {
              await api("/auth/verify", { email, ...data, ...(link ? { link } : {}) });
              if (link || invite) history.replaceState(null, "", "/");
              location.reload();
            }
          }}
        >
          <h2>{t("Sign in")}</h2>
          {!email ? (
            <Field label="Email" name="email" type="email" required />
          ) : (
            <>
              <strong>{email}</strong>
              {!link && <Field label="Verification code" name="code" required />}
              <p className="meta">{t("First visit? Enter your name to activate your profile.")}</p>
              <Field label="Nickname" name="name" required={activation} />
              <Field label="Real name" name="real" required={activation} />
            </>
          )}
          <button type="submit" className="primary">
            {t(email ? "Sign in" : "Send code")}
          </button>
          {email ? (
            <button
              type="button"
              onClick={() => {
                history.replaceState(null, "", "/");
                set(loginState());
              }}
            >
              {t("Start over")}
            </button>
          ) : (
            <button type="button" onClick={github}>
              {t("Continue with GitHub")}
            </button>
          )}
        </Form>
      </main>
    </div>
  );
}

function discussionPage(hash: string) {
  return /^#discussions\/\d+(?=\/|$)/.exec(hash)?.[0];
}

function Workspace({ me }: { me: Person }) {
  const [route, update] = useState({ hash: location.hash, refreshVersion: 0 });
  useEffect(() => {
    const onHash = (event: HashChangeEvent) => {
      update((prev) => ({ ...prev, hash: location.hash }));
      const from = new URL(event.oldURL).hash;
      const to = location.hash;
      const page = discussionPage(to);
      if (page && page === discussionPage(from) && !from.includes(":") && !to.includes(":")) return;
      window.scrollTo(0, 0);
    };
    const onRefresh = () => {
      update((prev) => ({ hash: location.hash, refreshVersion: prev.refreshVersion + 1 }));
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("refresh", onRefresh);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("refresh", onRefresh);
    };
  }, []);
  const [page, detail, source] = (route.hash.slice(1) || "discussions").split("/");
  const activeTab =
    page === "issues" || page === "boards" || page === "files" || page === "members"
      ? page
      : page === "settings"
        ? ""
        : "discussions";
  // Views of the same discussion share a read. Mutations still trigger a fresh read.
  const key = discussionPage(route.hash) ?? route.hash;
  const mainKey = page === "files" ? "files" : `${key}:${route.refreshVersion}`;

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#discussions">
          <BrandMark />
          Portal
        </a>
        <nav>
          {links.map(([path, label, Icon]) => (
            <a key={path} href={`#${path}`} aria-current={activeTab === path ? "page" : undefined}>
              <Icon size={17} />
              {t(label)}
            </a>
          ))}
        </nav>
        <button type="button" className="user-trigger" onClick={() => go("settings")}>
          <Avatar person={me} small />
          <span>{me.name}</span>
        </button>
      </header>
      <main className="workspace" key={mainKey}>
        {page === "members" ? (
          <DirectoryPage me={me} />
        ) : page === "settings" ? (
          <Profile />
        ) : page === "files" ? (
          <Files me={me} folder={detail} />
        ) : page === "boards" ? (
          <Boards />
        ) : (
          <Threads
            kind={page === "issues" ? "issues" : "discussions"}
            detail={detail}
            source={source}
          />
        )}
      </main>
    </>
  );
}

function Portal() {
  const [me, set] = useState<Person | null>();
  const [error, show] = useState("");
  useEffect(() => {
    const handler = (e: Event) => show((e as CustomEvent).detail);
    window.addEventListener("failure", handler);
    run(async () => {
      await language();
      const response = await fetch("/me");
      if (response.status === 401) {
        set(null);
        return;
      }
      if (!response.ok) throw Error(t("Request failed. Try again"));
      await taxonomy();
      set(await response.json());
    });
    return () => window.removeEventListener("failure", handler);
  }, []);
  return (
    <>
      {error && (
        <button className="error" type="button" onClick={() => show("")}>
          <span>{error}</span>
          <X size={16} />
        </button>
      )}
      {me === undefined ? <Loading /> : me ? <Workspace me={me} /> : <Login />}
    </>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Portal />);
