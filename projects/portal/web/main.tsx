import "@fontsource-variable/dm-sans";
import "./style.css";
import {
  CircleDot,
  Columns3,
  Folder,
  MessageCircle,
  Orbit,
  Settings,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Boards } from "./boards.tsx";
import { Files } from "./files.tsx";
import { DirectoryPage, Profile } from "./people.tsx";
import {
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
  ["discussions", "Discussions", MessageCircle],
  ["issues", "Issues", CircleDot],
  ["boards", "Boards", Columns3],
  ["files", "Files", Folder],
  ["members", "Members", Users],
] as const;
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
    <main className="login">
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
        <Orbit size={44} />
        <h1>Portal</h1>
        {!email ? (
          <Field label="Email" name="email" type="email" required />
        ) : (
          <>
            <strong>{email}</strong>
            {!link && <Field label="Verification code" name="code" required />}
            <p>{t("First visit? Enter your name to activate your profile.")}</p>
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
  );
}
function Workspace({ me }: { me: Person }) {
  const [route, update] = useState({ hash: location.hash, version: 0 });
  useEffect(() => {
    const change = () => {
      update((prev) => ({ hash: location.hash, version: prev.version + 1 }));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", change);
    window.addEventListener("refresh", change);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("refresh", change);
    };
  }, []);
  const [page, detail, source] = (route.hash.slice(1) || "discussions").split("/");
  return (
    <>
      <header>
        <a className="brand" href="#discussions">
          <Orbit />
          Portal
        </a>
        <nav>
          {links.map(([path, label, Icon]) => (
            <a key={path} href={`#${path}`} aria-current={page === path ? "page" : undefined}>
              <Icon size={18} />
              {t(label)}
            </a>
          ))}
        </nav>
        <button type="button" onClick={() => go("settings")}>
          <Settings size={18} />
          {me.name}
        </button>
      </header>
      <main key={route.version}>
        {page === "members" ? (
          <DirectoryPage me={me} />
        ) : page === "settings" ? (
          <Profile />
        ) : page === "files" ? (
          <Files folder={detail} />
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
          {error}
          <X />
        </button>
      )}
      {me === undefined ? <Loading /> : me ? <Workspace me={me} /> : <Login />}
    </>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Portal />);
