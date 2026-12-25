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

export function Loading() {
  return <LoaderCircle className="spin" aria-label={t("Loading")} />;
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
  return url ? (
    <img className={cls} alt="" src={url} />
  ) : (
    <span className={cls}>{(person.name ?? person.login ?? "?").slice(0, 1).toUpperCase()}</span>
  );
}

export function github() {
  run(async () => {
    location.href = (await api<{ url: string }>("/github", {})).url;
  });
}
