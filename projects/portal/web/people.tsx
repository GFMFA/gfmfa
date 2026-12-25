import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { Upload } from "./media.tsx";
import {
  Avatar,
  api,
  type Directory,
  Field,
  Form,
  github,
  Heading,
  type Person,
  refresh,
  run,
  Skeleton,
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
  const activeInvites =
    invites?.filter((i) => !i.revoked && i.remaining && i.expires > Date.now() / 1000) ?? [];
  return (
    <div className="admin-panels">
      <details className="disclosure-panel">
        <summary>
          {t("Invite members")}
          <ChevronDown size={16} className="disclosure-chevron" aria-hidden="true" />
        </summary>
        <div className="disclosure-body">
          <Form
            submit={async (f) => {
              const result = await api<{ url: string }>("/invites", {
                email: f.get("email") || undefined,
                role: f.get("role"),
                groups: f.getAll("groups"),
                uses: Number(f.get("uses")),
                days: Number(f.get("days")),
              });
              set(result.url);
            }}
          >
            <p className="meta">
              {t("Leave email blank for a shared link. Admin invites require an email.")}
            </p>
            <Field name="email" label="Email" type="email" />
            <Role />
            {data.groups.length > 0 && (
              <fieldset className="chip-group">
                <legend>{t("Groups")}</legend>
                <div className="chips">
                  {data.groups.map((g) => (
                    <label className="chip" key={g.id}>
                      <input type="checkbox" name="groups" value={g.id} />
                      <span>{g.name}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <Field name="uses" value="1" label="Uses" type="number" required />
            <Field name="days" value="7" type="number" label="Expires in days" required />
            <button className="primary" type="submit">
              {t("Create invite")}
            </button>
            {url && (
              <>
                <input readOnly value={url} onFocus={(e) => e.target.select()} />
                <button type="button" onClick={refresh}>
                  {t("Done")}
                </button>
              </>
            )}
          </Form>
          {activeInvites.length > 0 && (
            <div className="panel-list">
              {activeInvites.map((i) => (
                <div className="panel-item" key={i.id}>
                  <div className="entry-head-meta">
                    <span>{i.email ?? i.id.slice(0, 8)}</span>
                    <span className="meta tabular">
                      {t("Uses")}: {i.remaining}
                    </span>
                  </div>
                  <button type="button" onClick={() => run(() => save(`/invites/${i.id}`, {}))}>
                    {t("Revoke")}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
      <details className="disclosure-panel">
        <summary>
          {t("Manage groups")}
          <ChevronDown size={16} className="disclosure-chevron" aria-hidden="true" />
        </summary>
        <div className="disclosure-body">
          <div className="panel-stack">
            {[...data.groups, { id: "", name: "" }].map((g) => (
              <Form
                key={g.id}
                submit={async (f) =>
                  save("/groups", { id: g.id || undefined, name: f.get("name") })
                }
              >
                <Field name="name" label="Name" value={g.name} required />
                <div className="row" style={{ margin: 0 }}>
                  <button className="primary" type="submit">
                    {t(g.id ? "Save" : "Create")}
                  </button>
                  {g.id && (
                    <button
                      type="button"
                      className="danger"
                      onClick={() => {
                        if (confirm(t("Delete this group?"))) {
                          run(() => save(`/groups/${g.id}/delete`, {}));
                        }
                      }}
                    >
                      {t("Delete")}
                    </button>
                  )}
                </div>
              </Form>
            ))}
          </div>
        </div>
      </details>
    </div>
  );
}

export function DirectoryPage({ me }: { me: Person }) {
  const data = useData<Directory>("/members");
  const [group, pick] = useState("");
  if (!data) return <Skeleton variant="list" />;
  const isAdmin = me.role === "admin";
  const rank = (member: string, group_id: string) =>
    data.roster.find((r) => r.member === member && r.group_id === group_id)?.rank;
  const managed = data.groups.filter((g) => isAdmin || rank(me.id, g.id) === "lead");

  return (
    <>
      <Heading label="Members" />
      {isAdmin && <Admin data={data} />}
      {data.groups.length > 0 && (
        <div className="segmented">
          {[{ id: "", name: t("All") }, ...data.groups].map((g) => (
            <button
              type="button"
              aria-pressed={group === g.id}
              key={g.id}
              onClick={() => pick(g.id)}
            >
              {g.name}
            </button>
          ))}
        </div>
      )}
      <div className="sheet">
        {data.members
          .filter((p) => !group || rank(p.id, group))
          .map((p) => {
            const manageableGroups = managed.filter((g) => isAdmin || rank(p.id, g.id) !== "lead");
            const canManageRole = isAdmin && p.id !== me.id;
            return (
              <article className="member-row" key={p.id}>
                <div className="row" style={{ marginTop: 0 }}>
                  <Avatar person={p} />
                  <div className="grow">
                    <div className="row" style={{ margin: 0 }}>
                      <strong>{p.name}</strong>
                      <span className="meta">{p.real}</span>
                      {p.login && <span className="meta">@{p.login}</span>}
                      {p.role === "admin" && <span className="badge badge-role">{t("Admin")}</span>}
                    </div>
                    {p.summary && <p style={{ marginTop: 4 }}>{p.summary}</p>}
                    <div className="entry-meta">
                      <span>{p.email}</span>
                      {p.phone && <span>{p.phone}</span>}
                      {p.contact && <span>{p.contact}</span>}
                      {data.groups
                        .filter((g) => rank(p.id, g.id))
                        .map((g) => (
                          <span className="meta-kind" key={g.id}>
                            {g.name}
                            {rank(p.id, g.id) === "lead" ? ` (${t("Lead")})` : ""}
                          </span>
                        ))}
                    </div>
                  </div>
                </div>
                {(manageableGroups.length > 0 || canManageRole) && (
                  <details>
                    <summary>{t("Manage")}</summary>
                    {manageableGroups.map((g) => (
                      <label key={g.id} style={{ marginTop: 10, maxWidth: 280 }}>
                        {g.name}
                        <select
                          value={rank(p.id, g.id) ?? "remove"}
                          onChange={(e) =>
                            run(() =>
                              save(`/groups/${g.id}/roster`, {
                                member: p.id,
                                rank: e.target.value,
                              }),
                            )
                          }
                        >
                          <option value="remove">{t("No membership")}</option>
                          <option value="member">{t("Member")}</option>
                          {isAdmin && <option value="lead">{t("Lead")}</option>}
                        </select>
                      </label>
                    ))}
                    {canManageRole && (
                      <Form submit={async (f) => save(`/members/${p.id}`, { role: f.get("role") })}>
                        <Role value={p.role} />
                        <div className="row">
                          <button className="primary" type="submit">
                            {t("Save")}
                          </button>
                          <button
                            type="button"
                            className="danger"
                            onClick={() => {
                              if (confirm(t("Deactivate this member and revoke all sessions?"))) {
                                run(() => save(`/members/${p.id}`, { disable: true }));
                              }
                            }}
                          >
                            {t("Deactivate")}
                          </button>
                        </div>
                      </Form>
                    )}
                  </details>
                )}
              </article>
            );
          })}
      </div>
    </>
  );
}

export function Profile() {
  const me = useData<Person>("/me");
  const identity = useData<{ login?: string; avatar?: string }>("/identity");
  if (!me || !identity) return <Skeleton variant="settings" />;

  return (
    <div className="settings-shell">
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
      <section className="settings-card">
        <div className="row" style={{ marginTop: 0 }}>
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
        </div>
        {identity.login && <small>{t("Connected to GitHub")}</small>}
      </section>

      <section className="settings-card">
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
          <label className="inline-check">
            <input name="notify" type="checkbox" defaultChecked={!!me.notify} />
            {t("Email notifications")}
          </label>
          <button className="primary" type="submit">
            {t("Save")}
          </button>
        </Form>
      </section>
    </div>
  );
}
