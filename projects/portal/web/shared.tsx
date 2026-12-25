import { LoaderCircle } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Copy } from "../src/copy.ts";

let locale: Partial<Record<Copy, string>> = {};
let labels: Record<string, string> = {};

export function t(key: Copy) {
  return locale[key] ?? key;
}

export function term(value?: string) {
  return value ? (Object.hasOwn(labels, value) ? labels[value] : value) : "";
}

export function warn(error: unknown) {
  window.dispatchEvent(
    new CustomEvent("failure", { detail: error instanceof Error ? error.message : t("Try again") }),
  );
}

export async function api<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(
    path,
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
  );
  if (response.status === 401 && path !== "/me") location.reload();
  if (response.status === 409) {
    throw new Error(
      t("Check the result before submitting again. The original request may still be in progress."),
    );
  }
  if (!response.ok) {
    throw new Error(
      response.status === 403
        ? t("Access denied")
        : response.status === 400
          ? t("Check the required fields")
          : response.status === 413
            ? t("This file exceeds the size limit")
            : response.status === 429
              ? t("Limit reached. Check storage or try later")
              : t("Request failed. Try again"),
    );
  }
  const result = await response.json<T>();
  if (
    data !== undefined &&
    result &&
    typeof result === "object" &&
    "recoveryRequired" in result &&
    result.recoveryRequired
  ) {
    const number = "number" in result ? `#${result.number} ` : "";
    warn(
      new Error(
        number + t("Contribution saved. Ask an admin to verify authorship and assignments."),
      ),
    );
  }
  return result;
}

export async function language() {
  const pack = await api<{ ui: typeof locale; taxonomy: typeof labels; lang: string }>("/locale");
  locale = pack.ui ?? {};
  document.documentElement.lang = pack.lang ?? "en";
}

export async function taxonomy() {
  labels = await api("/taxonomy");
}

export const refresh = () => window.dispatchEvent(new Event("refresh"));

export function go(hash: string) {
  if (location.hash === `#${hash}`) refresh();
  else location.hash = hash;
}

export function run(action: () => Promise<unknown>) {
  action().catch(warn);
}

export function useData<T>(path: string) {
  const [data, set] = useState<T>();
  useEffect(() => {
    let active = true;
    api<T>(path)
      .then((value) => {
        if (active) set(value);
      })
      .catch(warn);
    return () => {
      active = false;
    };
  }, [path]);
  return data;
}

export function Loading({ inline = false }: { inline?: boolean }) {
  return (
    <LoaderCircle
      className={inline ? "spin-inline" : "spin"}
      size={inline ? 18 : 24}
      aria-label={t("Loading")}
    />
  );
}

const SKELETON_ROWS = ["r1", "r2", "r3", "r4", "r5"] as const;
const SKELETON_LANES = ["l1", "l2", "l3"] as const;
const SKELETON_CARDS = ["c1", "c2", "c3"] as const;
const SKELETON_FOLDERS = ["f1", "f2", "f3", "f4"] as const;

function SkeletonRows() {
  return (
    <div className="sheet">
      {SKELETON_ROWS.map((key) => (
        <div className="sk-row" key={key}>
          <span className="sk sk-circle" style={{ width: 34, height: 34 }} />
          <div className="sk-stack">
            <span className="sk" style={{ height: 15, width: "58%" }} />
            <span className="sk" style={{ height: 12, width: "36%" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function Skeleton({
  variant,
}: {
  variant:
    | "rows"
    | "list"
    | "threads"
    | "form"
    | "detail"
    | "boards"
    | "library"
    | "library-sheet"
    | "settings";
}) {
  if (variant === "rows") {
    return (
      <div role="status" aria-label={t("Loading")}>
        <SkeletonRows />
      </div>
    );
  }
  if (variant === "threads") {
    return (
      <div role="status" aria-label={t("Loading")}>
        <div className="heading">
          <span className="sk sk-heading" />
          <span className="sk sk-control" style={{ width: 156 }} />
        </div>
        <span className="sk sk-segmented" />
        <div className="tools">
          <span className="sk sk-control grow" style={{ minWidth: 180 }} />
          <span className="sk sk-control" style={{ width: 108 }} />
        </div>
        <SkeletonRows />
      </div>
    );
  }
  if (variant === "list") {
    return (
      <div role="status" aria-label={t("Loading")}>
        <div className="heading">
          <span className="sk sk-heading" />
        </div>
        <SkeletonRows />
      </div>
    );
  }
  if (variant === "form") {
    return (
      <div role="status" aria-label={t("Loading")}>
        <span className="sk" style={{ height: 14, width: 92, marginBottom: 14 }} />
        <div className="heading">
          <span className="sk sk-heading" style={{ width: 200 }} />
        </div>
        <div className="sk-stack" style={{ maxWidth: "var(--measure)", gap: 16 }}>
          <span className="sk sk-control" style={{ width: "100%" }} />
          <span className="sk sk-control" style={{ width: "100%" }} />
          <span className="sk" style={{ height: 148, width: "100%" }} />
          <span className="sk sk-control" style={{ width: 104 }} />
        </div>
      </div>
    );
  }
  if (variant === "detail") {
    return (
      <div role="status" aria-label={t("Loading")}>
        <span className="sk" style={{ height: 14, width: 92, marginBottom: 14 }} />
        <span className="sk sk-heading" style={{ width: "62%", marginBottom: 16 }} />
        <span className="sk" style={{ height: 14, width: "42%", marginBottom: 24 }} />
        <div className="post">
          <div className="post-head">
            <span className="sk sk-circle" style={{ width: 28, height: 28 }} />
            <span className="sk" style={{ height: 14, width: 120 }} />
          </div>
          <div className="sk-stack" style={{ maxWidth: "65ch" }}>
            <span className="sk" style={{ height: 14, width: "92%" }} />
            <span className="sk" style={{ height: 14, width: "84%" }} />
            <span className="sk" style={{ height: 14, width: "56%" }} />
          </div>
        </div>
      </div>
    );
  }
  if (variant === "boards") {
    return (
      <div role="status" aria-label={t("Loading")}>
        <span className="sk sk-subheading" />
        <span className="sk sk-segmented narrow" />
        <div className="lanes">
          {SKELETON_LANES.map((lane) => (
            <section className={lane === "l1" ? "active" : ""} key={lane}>
              <div className="lane-head">
                <span className="sk" style={{ height: 16, width: 96 }} />
                <span className="sk" style={{ height: 14, width: 20 }} />
              </div>
              {SKELETON_CARDS.map((card) => (
                <div className="sk-card" key={card}>
                  <span className="sk" style={{ height: 14, width: "78%" }} />
                  <span className="sk" style={{ height: 12, width: "44%" }} />
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    );
  }
  if (variant === "library" || variant === "library-sheet") {
    return (
      <div role="status" aria-label={t("Loading")}>
        <div className="heading">
          <span className="sk sk-heading" />
          {variant === "library" && <span className="sk sk-control" style={{ width: 108 }} />}
        </div>
        <span className="sk sk-segmented" />
        {variant === "library" ? (
          <div className="library-shell">
            <aside className="library-sidebar">
              <span className="sk" style={{ height: 16, width: 80, marginBottom: 14 }} />
              <div className="sk-stack">
                {SKELETON_FOLDERS.map((key) => (
                  <span className="sk" key={key} style={{ height: 28, width: "100%" }} />
                ))}
              </div>
            </aside>
            <section className="library-main">
              <span className="sk" style={{ height: 22, width: 140, marginBottom: 14 }} />
              <div className="sheet">
                {SKELETON_CARDS.map((key) => (
                  <div className="sk-row" key={key}>
                    <div className="sk-stack">
                      <span className="sk" style={{ height: 15, width: "42%" }} />
                      <span className="sk" style={{ height: 12, width: "24%" }} />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : (
          <div className="sheet">
            {SKELETON_CARDS.map((key) => (
              <div className="sk-row" key={key}>
                <div className="sk-stack">
                  <span className="sk" style={{ height: 15, width: "42%" }} />
                  <span className="sk" style={{ height: 12, width: "24%" }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="settings-shell" role="status" aria-label={t("Loading")}>
      <div className="heading">
        <span className="sk sk-heading" />
        <span className="sk sk-control" style={{ width: 92 }} />
      </div>
      <section className="settings-card">
        <div className="row" style={{ marginTop: 0 }}>
          <span className="sk sk-circle" style={{ width: 34, height: 34 }} />
          <span className="sk sk-control" style={{ width: 112 }} />
          <span className="sk sk-control" style={{ width: 140 }} />
        </div>
      </section>
      <section className="settings-card">
        <div className="sk-stack">
          {SKELETON_FOLDERS.map((key) => (
            <span className="sk" key={key} style={{ height: 42, width: "100%" }} />
          ))}
        </div>
      </section>
    </div>
  );
}

export function Form({
  submit,
  children,
}: {
  submit: (form: FormData, requestId: string) => Promise<unknown>;
  children: ReactNode;
}) {
  const [busy, set] = useState(false);
  const request = useRef<string | null>(null);
  function edited({ target }: { target: EventTarget }) {
    if (target instanceof HTMLElement && "name" in target && target.name) request.current = null;
  }
  return (
    <form
      onInput={edited}
      onChange={edited}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        set(true);
        const data = new FormData(event.currentTarget);
        run(async () => {
          try {
            request.current ??= crypto.randomUUID();
            await submit(data, request.current);
            request.current = null;
          } finally {
            set(false);
          }
        });
      }}
    >
      <fieldset disabled={busy}>{children}</fieldset>
    </form>
  );
}

export function Field({
  name,
  label,
  value = "",
  type = "text",
  required = false,
}: {
  name: string;
  label: Copy;
  value?: string;
  type?: string;
  required?: boolean;
}) {
  return (
    <label>
      {t(label)}
      <input type={type} name={name} required={required} defaultValue={value} />
    </label>
  );
}

export function Heading({ label, children }: { label: Copy; children?: ReactNode }) {
  return (
    <div className="heading">
      <h1>{t(label)}</h1>
      {children}
    </div>
  );
}

export type Person = {
  id: string;
  name: string;
  real: string;
  email: string;
  role: "admin" | "member";
  summary: string;
  phone: string;
  contact: string;
  notify: number;
  login?: string;
  avatar?: string | null;
  sync_avatar?: number;
  github_avatar?: string | null;
};

export type Directory = {
  members: Person[];
  groups: { id: string; name: string }[];
  roster: { group_id: string; member: string; rank: string }[];
};

export function Avatar({ person, small = false }: { person: Partial<Person>; small?: boolean }) {
  const url = person.sync_avatar
    ? person.github_avatar
    : person.avatar
      ? `/assets/${person.avatar}`
      : null;
  const cls = small ? "avatar avatar-sm" : "avatar";
  const size = small ? 28 : 34;
  return url ? (
    <img className={cls} alt="" src={url} width={size} height={size} />
  ) : (
    <span className={cls}>{(person.name ?? person.login ?? "?").slice(0, 1).toUpperCase()}</span>
  );
}

export function github() {
  run(async () => {
    location.href = (await api<{ url: string }>("/github", {})).url;
  });
}
