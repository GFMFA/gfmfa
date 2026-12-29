import { useState } from "react";
import type { Calls } from "../http.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, Dialog, ErrorText } from "./Controls.tsx";
import { fileSize } from "./file-size.ts";
import { Invitations } from "./Invitations.tsx";

type Person = Calls["roster"]["output"][number];
type Settings = { person: Person; close: () => void; done: () => void };
const reset =
  "重新启用后，仅恢复在广场和全员可见空间的访问权限。原有角色、关注和私密空间成员资格不会恢复。";

function Restore({ person, close, done }: Settings) {
  const task = useTask();
  const [lost, setLost] = useState(false);
  const [checked, setChecked] = useState(false);
  const [sent, setSent] = useState(false);
  const id = person.id;
  return (
    <Dialog title={`重新启用成员 · ${person.realName}`} close={close}>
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
    <div className="stack">
      <div className="row wrap">
        {actions.map((name) => (
          <button className="cap" type="button" key={name} onClick={() => setDialog(name)}>
            {name}
          </button>
        ))}
      </div>
      {dialog === "更正真实姓名" && (
        <form
          className="row wrap"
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
          title={`${role} · ${realName}`}
          confirm="确认更改"
          close={close}
          accept={async () => {
            await call("setOrgAdmin", { id, orgAdmin: !orgAdmin });
            done();
          }}
        >
          <p>
            {orgAdmin
              ? "此成员签发的有效邀请将同时撤销。"
              : "此成员将能邀请和停用成员，也可以取消其他组织管理员的权限。"}
          </p>
        </Confirm>
      )}
      {dialog === "强制退出登录" && (
        <Confirm
          title={`强制退出登录 · ${realName}`}
          confirm="确认退出"
          close={close}
          accept={async () => {
            await call("forceSignOut", { id });
            done();
          }}
        >
          <p>此成员将从所有设备退出，仍可通过邮箱验证码登录。</p>
        </Confirm>
      )}
      {dialog === "停用成员" && (
        <Confirm
          title={`停用成员 · ${realName}`}
          confirm="确认停用"
          close={close}
          accept={async () => {
            await call("deactivate", { id });
            done();
          }}
        >
          <p>
            此成员将立即退出登录，失去所有角色和私密空间的访问权限。头像、简介和联系方式将被清除。
          </p>
          <p className="error">
            若私密空间因此没有成员，该空间将永久无法访问。请先提醒本人安排交接。
          </p>
        </Confirm>
      )}
      {dialog === "重新启用成员" && <Restore person={person} close={close} done={done} />}
    </div>
  );
}

export default function Administration({ self }: { self: string }) {
  const list = useLoad("roster", {});
  const [selected, select] = useState("");
  const names = new Map(list.data?.map((row) => [row.id, row.realName]));
  return (
    <div className="stack">
      <h2>组织管理</h2>
      <Invitations names={names} />
      <h3 className="block">成员管理</h3>
      <ErrorText message={list.error} retry={list.reload} />
      <div>
        {list.data?.map((person) => (
          <section className="list-row" key={person.id}>
            <div className="row wrap">
              <strong>{person.realName}</strong>
              {person.displayName && <span>{person.displayName}</span>}
              {person.orgAdmin && <span className="muted">组织管理员</span>}
              {!person.active && <span className="cap">已停用</span>}
              <button
                type="button"
                aria-label={`管理${person.realName}`}
                className="end link"
                aria-expanded={selected === person.id}
                onClick={() => select(selected === person.id ? "" : person.id)}
              >
                {selected === person.id ? "收起" : "管理"}
              </button>
            </div>
            {selected === person.id && (
              <Manage
                person={person}
                reload={() => {
                  if (person.id === self) location.reload();
                  else list.reload();
                }}
              />
            )}
          </section>
        ))}
      </div>
      <Orphans />
    </div>
  );
}

function Orphans() {
  const list = useLoad("orphans", {});
  const [chosen, choose] = useState("");
  if (!list.data?.length) return <ErrorText message={list.error} retry={list.reload} />;
  const details = (row: Calls["orphans"]["output"][number]) => (
    <div className="stack">
      <code>{row.id}</code>
      <div>
        <p>创建于 {new Date(row.created).toLocaleString("zh-CN")}</p>
        <p>最后一名成员离开于 {new Date(row.orphaned).toLocaleString("zh-CN")}</p>
        <p>占用空间　{fileSize(row.bytes)}</p>
      </div>
    </div>
  );
  return (
    <section className="block">
      <h3>无成员空间</h3>
      {list.data.map((row) => (
        <div key={row.id} className="list-row row wrap">
          {details(row)}
          <button type="button" className="end" onClick={() => choose(row.id)}>
            永久删除无成员空间
          </button>
          {chosen === row.id && (
            <Confirm
              title="永久删除无成员空间"
              confirm="确认永久删除"
              close={() => choose("")}
              accept={async () => {
                await call("dispose", { id: row.id, confirm: true, blind: true });
                list.reload();
              }}
            >
              {details(row)}
              <p className="error">所有内容都将永久删除，无法恢复。其他空间的副本会保留。</p>
            </Confirm>
          )}
        </div>
      ))}
    </section>
  );
}
