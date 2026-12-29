import { useState } from "react";
import type { Calls } from "../http.ts";
import { matches } from "../recognition.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, Dialog, ErrorText, Loading } from "./Controls.tsx";
import { fileSize } from "./file-size.ts";
import { Invitations } from "./Invitations.tsx";
import { glideHandlers } from "./motion.ts";
import { Identity } from "./Profiles.tsx";
import { useLocation } from "./router.ts";
import { useReturnScroll } from "./session.ts";
import "./governance.css";
import { memberLabel, type Person as Profile } from "./Picker.tsx";

type Person = Calls["roster"]["output"][number] & { profile?: Profile };
type Settings = { person: Person; close: () => void; done: () => void };
const reset =
  "重新启用后，仅恢复在广场和全员可见空间的访问权限。原有角色、关注和私密空间成员资格不会恢复。";

function Subject({ person }: { person: Person }) {
  return (
    <div className="decision-subject">
      {person.profile ? (
        <Identity person={{ ...person.profile, ...person }} />
      ) : (
        <strong>{memberLabel(person)}</strong>
      )}
    </div>
  );
}

function Restore({ person, close, done }: Settings) {
  const task = useTask();
  const [lost, setLost] = useState(false);
  const [checked, setChecked] = useState(false);
  const [sent, setSent] = useState(false);
  const id = person.id;
  return (
    <Dialog title="重新启用成员" close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          task.run(async () => {
            if (!lost) await call("reactivate", { id });
            else if (sent) await call("finishRecovery", { id, code: String(fields.get("code")) });
            else {
              await call("startRecovery", {
                id,
                confirmed: checked,
                email: String(fields.get("email")),
              });
              setSent(true);
              return;
            }
            done();
          });
        }}
      >
        <Subject person={person} />
        <p>默认继续使用原邮箱。{reset}</p>
        <label className="choice">
          <input
            type="checkbox"
            disabled={sent}
            checked={lost}
            onChange={(e) => setLost(e.target.checked)}
          />
          更换已丢失的邮箱
        </label>
        {lost && (
          <>
            <label>
              新邮箱
              <input name="email" type="email" required readOnly={sent} />
            </label>
            <label className="choice">
              <input
                type="checkbox"
                checked={checked}
                disabled={sent}
                onChange={(e) => setChecked(e.target.checked)}
                required
              />
              我已通过新邮箱以外的原有可信渠道核实本人身份
            </label>
            {sent && (
              <label>
                重新启用码 <small>向本人确认，请勿索取登录验证码。</small>
                <input inputMode="numeric" name="code" pattern="[0-9]{6}" required />
              </label>
            )}
          </>
        )}
        <ErrorText message={task.error} />
        <div className="row">
          <button type="button" className="end" onClick={close}>
            取消
          </button>
          <button type="submit" disabled={task.busy || (lost && !checked)} className="primary">
            {lost && !sent ? "发送重新启用码" : "确认重新启用"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Manage({ person, reload }: { person: Person; reload: () => void }) {
  const [dialog, setDialog] = useState("");
  const task = useTask();
  const close = () => setDialog("");
  const done = () => {
    close();
    reload();
  };
  const { id, realName, orgAdmin, active } = person;
  const role = orgAdmin ? "取消组织管理员" : "设为组织管理员";
  const actions = active
    ? ["更正真实姓名", role, "强制退出登录", "停用成员"]
    : ["更正真实姓名", "重新启用成员"];
  return (
    <div className="stack member-actions">
      <div className="action-set">
        {actions.map((name) => (
          <button
            className={name === "停用成员" ? "destructive" : undefined}
            type="button"
            key={name}
            onClick={() => setDialog(name)}
          >
            {name}
          </button>
        ))}
      </div>
      {dialog === "更正真实姓名" && (
        <form
          className="row wrap correct-name"
          onSubmit={(event) => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get("name"));
            task.run(async () => {
              await call("correctName", { id, realName: name });
              done();
            });
          }}
        >
          <label className="grow">
            真实姓名
            <input name="name" defaultValue={realName} required maxLength={64} />
          </label>
          <button type="submit" disabled={task.busy} className="primary">
            保存姓名
          </button>
          <button type="button" onClick={close}>
            取消
          </button>
        </form>
      )}
      <ErrorText message={task.error} />
      {dialog === role && (
        <Confirm
          title={role}
          confirm="确认更改"
          close={close}
          accept={async () => {
            await call("setOrgAdmin", { id, orgAdmin: !orgAdmin });
            done();
          }}
        >
          <Subject person={person} />
          <p>
            {orgAdmin
              ? "此成员签发的有效邀请将同时撤销。"
              : "此成员将能邀请和停用成员，也可以取消其他组织管理员的权限。"}
          </p>
        </Confirm>
      )}
      {dialog === "强制退出登录" && (
        <Confirm
          title="强制退出登录"
          confirm="确认退出"
          close={close}
          accept={async () => {
            await call("forceSignOut", { id });
            done();
          }}
        >
          <Subject person={person} />
          <p>此成员将从所有设备退出，仍可通过邮箱验证码登录。</p>
        </Confirm>
      )}
      {dialog === "停用成员" && (
        <Confirm
          destructive
          title="停用成员"
          confirm="确认停用"
          close={close}
          accept={async () => {
            await call("deactivate", { id });
            done();
          }}
        >
          <Subject person={person} />
          <p>
            此成员将在所有设备上退出登录，失去管理权限、关注和私密空间的访问权限。头像、简介和联系方式将被清除。
            {orgAdmin && "此成员签发的有效邀请也将撤销。"}
          </p>
          <p className="error">
            若私密空间因此不再有成员，该空间将永久无法访问。请先提醒本人交接。
          </p>
        </Confirm>
      )}
      {dialog === "重新启用成员" && <Restore person={person} close={close} done={done} />}
    </div>
  );
}

export default function Administration({ self }: { self: string }) {
  const loc = useLocation();
  const navGlide = glideHandlers("a[href]");
  const section = new URLSearchParams(loc.search).get("section");
  const members = section === "members";
  const orphans = section === "orphans";
  return (
    <div className="stack organization">
      <div className="row">
        <h2>组织管理</h2>
        <a className="end" href="/members">
          成员通讯录
        </a>
      </div>
      <nav className="row destinations glide-x" aria-label="组织管理" {...navGlide}>
        <a href="/admin" aria-current={!members && !orphans ? "page" : undefined}>
          邀请成员
        </a>
        <a href="?section=members" aria-current={members ? "page" : undefined}>
          成员管理
        </a>
        <a href="?section=orphans" aria-current={orphans ? "page" : undefined}>
          无成员空间
        </a>
      </nav>
      {orphans ? <Orphans /> : members ? <Members self={self} /> : <Invitations />}
    </div>
  );
}

function Members({ self }: { self: string }) {
  const list = useLoad("roster", {});
  const directory = useLoad("directory", {});
  const [selected, select] = useState("");
  const [query, search] = useState("");
  useReturnScroll(!!list.data && !!directory.data);
  const profiles = new Map(directory.data?.map((profile) => [profile.id, profile]));
  const people = list.data?.map((person) => ({
    ...person,
    profile: person.active ? profiles.get(person.id) : undefined,
  }));
  const results = people?.filter((person) =>
    matches(person.profile ?? { keys: [person.realName, person.displayName] }, query),
  );
  function reload() {
    if (selected === self) location.reload();
    else {
      list.reload();
      directory.reload();
    }
  }
  return (
    <section className="stack">
      <input
        type="search"
        aria-label="查找成员"
        className="short"
        placeholder="姓名、显示名或拼音"
        value={query}
        onChange={(event) => {
          search(event.target.value);
          select("");
        }}
      />
      <ErrorText message={list.error} retry={list.reload} />
      <ErrorText message={directory.error} retry={directory.reload} />
      {(!list.data || !directory.data) && !list.error && !directory.error && (
        <Loading layout="people" />
      )}
      {results?.length === 0 && (
        <p className="empty">
          没有找到成员。
          {query && (
            <button type="button" className="link" onClick={() => search("")}>
              清空搜索
            </button>
          )}
        </p>
      )}
      {results &&
        (directory.data || directory.error) &&
        [true, false].map((active) => {
          const group = results.filter((p) => p.active === active);
          if (!group.length) return null;
          return (
            <section key={String(active)} className="roster">
              <h3>
                {active ? "组织成员" : "已停用成员"} <small>{group.length} 人</small>
              </h3>
              {group.map((person) => (
                <section className="list-row" key={person.id}>
                  <div className="row">
                    <div className="grow">
                      {person.profile ? (
                        <Identity person={{ ...person.profile, ...person }} />
                      ) : (
                        <div className="row wrap member-name">
                          <strong>{person.displayName || person.realName}</strong>
                          {person.displayName && <span>{person.realName}</span>}
                          {person.orgAdmin && <small>组织管理员</small>}
                          {!person.active && <span className="cap">已停用</span>}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`管理${memberLabel(person)}`}
                      className="link"
                      aria-expanded={selected === person.id}
                      onClick={() => select(selected === person.id ? "" : person.id)}
                    >
                      {selected === person.id ? "收起" : "管理"}
                    </button>
                  </div>
                  {selected === person.id && <Manage person={person} reload={reload} />}
                </section>
              ))}
            </section>
          );
        })}
    </section>
  );
}

function Orphans() {
  const list = useLoad("orphans", {});
  const [chosen, choose] = useState("");
  useReturnScroll(!!list.data);
  if (!list.data)
    return list.error ? <ErrorText message={list.error} retry={list.reload} /> : <Loading />;
  const details = (row: Calls["orphans"]["output"][number]) => (
    <div className="orphan-facts">
      <code>{row.id}</code>
      <div>
        <p>
          创建时间 <time className="time">{new Date(row.created).toLocaleString("zh-CN")}</time>
        </p>
        <p>
          最后一人离开{" "}
          <time className="time">{new Date(row.orphaned).toLocaleString("zh-CN")}</time>
        </p>
        <p>
          占用空间 <span className="time">{fileSize(row.bytes)}</span>
        </p>
      </div>
    </div>
  );
  return (
    <section>
      <ErrorText message={list.error} retry={list.reload} />
      {!list.data.length && (
        <p className="empty">
          当前没有需要处置的无成员空间。
          <a className="link" href="?section=members">
            查看成员
          </a>
        </p>
      )}
      {list.data.map((row) => (
        <div key={row.id} className="list-row row wrap">
          {details(row)}
          <button type="button" className="end destructive" onClick={() => choose(row.id)}>
            永久删除无成员空间
          </button>
          {chosen === row.id && (
            <Confirm
              destructive
              title="永久删除无成员空间"
              confirm="确认永久删除"
              close={() => choose("")}
              accept={async () => {
                await call("dispose", { id: row.id, confirm: true, blind: true });
                list.reload();
              }}
            >
              <div className="decision-subject">{details(row)}</div>
              <p>所有内容都将永久删除，无法恢复。其他空间的副本会保留。</p>
            </Confirm>
          )}
        </div>
      ))}
    </section>
  );
}
