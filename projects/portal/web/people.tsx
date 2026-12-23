import { useState } from "react";
import { Upload } from "./files.tsx";
import {
  Avatar,
  api,
  type Directory,
  Field,
  Form,
  github,
  Heading,
  Loading,
  type Person,
  refresh,
  run,
  t,
  useData,
} from "./shared.tsx";

async function save(path: string, data: unknown) {
  await api(path, data);
  refresh();
}
function Role({ value = "member" }: { value?: string }) {
  return (
    <label>
      {t("Role")}
      <select name="role" defaultValue={value}>
        <option value="member">{t("Member")}</option>
        <option value="admin">{t("Admin")}</option>
      </select>
    </label>
  );
}
function Admin({ data }: { data: Directory }) {
  const [url, set] = useState("");
  const invites =
    useData<{ id: string; email?: string; revoked: number; expires: number; remaining: number }[]>(
      "/invites",
    );
  return (
    <>
      <details>
        <summary>{t("Invite members")}</summary>
        <Form
          submit={async (f) => {
            const result = await api<{ url: string }>("/invites", {
              email: f.get("email") || undefined,
              real: f.get("real") || undefined,
              role: f.get("role"),
              groups: f.getAll("groups"),
              uses: Number(f.get("uses")),
              days: Number(f.get("days")),
            });
            set(result.url);
          }}
        >
          <p>{t("Leave email blank for a shared link. Admin invites require an email.")}</p>
          <Field name="email" label="Email" type="email" />
          <Field name="real" label="Real name" />
          <Role />
          <label>
            {t("Groups")}
            <select name="groups" multiple>
              {data.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <Field name="uses" value="1" label="Uses" type="number" required />
          <Field name="days" value="7" type="number" label="Expires in days" required />
          <button type="submit">{t("Create invite")}</button>
          {url && (
            <>
              <input readOnly value={url} onFocus={(e) => e.target.select()} />
              <button type="button" onClick={refresh}>
                {t("Done")}
              </button>
            </>
          )}
        </Form>
        {invites
          ?.filter((i) => !i.revoked && i.remaining && i.expires > Date.now() / 1000)
          .map((i) => (
            <div className="row" key={i.id}>
              {i.email ?? i.id.slice(0, 8)} · {i.remaining}
              <button type="button" onClick={() => run(() => save(`/invites/${i.id}`, {}))}>
                {t("Revoke")}
              </button>
            </div>
          ))}
      </details>
      <details>
        <summary>{t("Manage groups")}</summary>
        {[...data.groups, { id: "", name: "", slug: "" }].map((g) => (
          <Form
            key={g.id}
            submit={async (f) =>
              save("/groups", { id: g.id || undefined, ...Object.fromEntries(f) })
            }
          >
            <Field name="name" label="Name" value={g.name} required />
            <Field name="slug" label="GitHub team slug" value={g.slug} />
            <button type="submit">{t(g.id ? "Save" : "Create")}</button>
            {g.id && (
              <button
                type="button"
                onClick={() => {
                  if (confirm(t("Delete this group?")))
                    run(() => save(`/groups/${g.id}/delete`, {}));
                }}
              >
                {t("Delete")}
              </button>
            )}
          </Form>
        ))}
      </details>
    </>
  );
}
export function DirectoryPage({ me }: { me: Person }) {
  const data = useData<Directory>("/members");
  const [group, pick] = useState("");
  if (!data) return <Loading />;
  const admin = me.role === "admin";
  const rank = (member: string, group_id: string) =>
    data.roster.find((r) => r.member === member && r.group_id === group_id)?.rank;
  const managed = data.groups.filter((g) => admin || rank(me.id, g.id) === "lead");
  return (
    <>
      <Heading label="Members" />
      {admin && <Admin data={data} />}
      <div className="filters">
        {[{ id: "", name: t("All") }, ...data.groups].map((g) => (
          <button type="button" aria-pressed={group === g.id} key={g.id} onClick={() => pick(g.id)}>
            {g.name}
          </button>
        ))}
      </div>
      {data.members
        .filter((p) => !group || rank(p.id, group))
        .map((p) => (
          <article key={p.id}>
            <div className="row">
              <Avatar person={p} />
              <strong>{p.name}</strong>
              {p.real} {p.login && `@${p.login}`} {p.role === "admin" && t("Admin")}
            </div>
            <p>{p.summary}</p>
            <small>{[p.email, p.phone, p.contact].filter(Boolean).join(" · ")}</small>
            {data.groups
              .filter((g) => rank(p.id, g.id))
              .map((g) => (
                <span className="tag" key={g.id}>
                  {g.name} {rank(p.id, g.id) === "lead" && t("Lead")}
                </span>
              ))}
            {(managed.length > 0 || admin) && (
              <details>
                <summary>{t("Manage")}</summary>
                {managed
                  .filter((g) => admin || rank(p.id, g.id) !== "lead")
                  .map((g) => (
                    <label key={g.id}>
                      {g.name}
                      <select
                        value={rank(p.id, g.id) ?? "remove"}
                        onChange={(e) =>
                          run(() =>
                            save(`/groups/${g.id}/roster`, { member: p.id, rank: e.target.value }),
                          )
                        }
                      >
                        <option value="remove">{t("No membership")}</option>
                        <option value="member">{t("Member")}</option>
                        {admin && <option value="lead">{t("Lead")}</option>}
                      </select>
                    </label>
                  ))}
                {admin && p.id !== me.id && (
                  <Form submit={async (f) => save(`/members/${p.id}`, { role: f.get("role") })}>
                    <Role value={p.role} />
                    <button type="submit">{t("Save")}</button>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirm(t("Deactivate this member and revoke all sessions?")))
                          run(() => save(`/members/${p.id}`, { disable: true }));
                      }}
                    >
                      {t("Deactivate")}
                    </button>
                  </Form>
                )}
              </details>
            )}
          </article>
        ))}
    </>
  );
}
export function Profile() {
  const me = useData<Person>("/me");
  const identity = useData<{ login?: string; access: string; avatar?: string }>("/identity");
  if (!me || !identity) return <Loading />;
  return (
    <>
      <Heading label="Settings">
        <button
          type="button"
          onClick={() =>
            run(async () => {
              await api("/logout", {});
              location.replace("/");
            })
          }
        >
          {t("Sign out")}
        </button>
      </Heading>
      <div className="row">
        <Avatar person={{ ...me, github_avatar: identity.avatar }} />
        <Upload accept="image/*" done={(id) => run(() => save("/avatar", { id }))} />
        {identity.login && (
          <button type="button" onClick={() => run(() => save("/avatar", { sync: true }))}>
            {t("Use GitHub avatar")}
          </button>
        )}
        <button type="button" onClick={github}>
          {identity.login ? `@${identity.login}` : t("Connect GitHub")}
        </button>
        {t(identity.access === "write" ? "Direct authorship" : "Proxied authorship")}
      </div>
      <Form
        submit={async (f) => {
          await api("/profile", { ...Object.fromEntries(f), notify: f.get("notify") === "on" });
          location.reload();
        }}
      >
        <Field name="name" label="Nickname" value={me.name} required />
        <Field name="real" label="Real name" value={me.real} required />
        <Field name="summary" label="Role summary" value={me.summary} />
        <Field name="phone" label="Phone" value={me.phone} />
        <Field name="contact" label="Contact" value={me.contact} />
        <label>
          <input
            name="notify"
            type="checkbox"
            defaultChecked={
              me.notify === null ? !identity.login || identity.access === "none" : !!me.notify
            }
          />
          {t("Email notifications")}
        </label>
        <button className="primary" type="submit">
          {t("Save")}
        </button>
      </Form>
    </>
  );
}
