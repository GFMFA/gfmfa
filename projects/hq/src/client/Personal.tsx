import { useState } from "react";
import type { Member } from "../records.ts";
import { call, useLoad, useTask } from "./api.ts";
import { ErrorText, Loading } from "./Controls.tsx";
import { stamp } from "./PostList.tsx";
import { ProfilePhoto } from "./Profiles.tsx";
import { type Summary, spacePath } from "./scope.ts";

function Email({ me, update }: { me: Member; update: (me: Member) => void }) {
  const [editing, setEditing] = useState(false);
  const [sent, setSent] = useState("");
  const task = useTask();
  if (!editing)
    return (
      <div className="row wrap">
        <span>{me.email}</span>
        <button type="button" className="link" onClick={() => setEditing(true)}>
          更换邮箱
        </button>
      </div>
    );
  const close = () => {
    setEditing(false);
    setSent("");
  };
  return (
    <form
      className="stack short"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const field = (name: string) => String(form.get(name) ?? "").trim();
        task.run(async () => {
          if (!sent) {
            const email = field("email").toLowerCase();
            await call("startChange", { email });
            setSent(email);
            return;
          }
          await call("changeEmail", { oldCode: field("old"), newCode: field("next") });
          update({ ...me, email: sent });
          close();
        });
      }}
    >
      <p>更换邮箱需要验证两个邮箱。原邮箱已无法使用？请联系组织管理员。</p>
      <p className="muted">原邮箱　{me.email}</p>
      <label>
        新邮箱
        <input name="email" type="email" readOnly={!!sent} required />
      </label>
      {sent && (
        <>
          <label>
            原邮箱验证码
            <input name="old" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required />
          </label>
          <label>
            新邮箱验证码
            <input name="next" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required />
          </label>
        </>
      )}
      <ErrorText message={task.error} />
      <div className="row">
        <button type="submit" className="primary" disabled={task.busy}>
          {sent ? "确认更换" : "获取验证码"}
        </button>
        <button type="button" onClick={close}>
          取消
        </button>
      </div>
    </form>
  );
}

function Theme() {
  const [theme, setTheme] = useState(localStorage.getItem("theme") ?? "light dark");
  return (
    <fieldset className="block">
      <legend>外观</legend>
      <div className="row wrap">
        {Object.entries({ "light dark": "跟随系统", light: "浅色", dark: "深色" }).map(
          ([key, label]) => (
            <label className="choice" key={key}>
              <input
                type="radio"
                name="theme"
                value={key}
                checked={theme === key}
                onChange={() => {
                  setTheme(key);
                  localStorage.setItem("theme", key);
                  document.documentElement.dataset.theme = key;
                }}
              />
              {label}
            </label>
          ),
        )}
      </div>
    </fieldset>
  );
}

function Mine({ spaces }: { spaces: Summary[] }) {
  const list = useLoad("myPosts", {});
  return (
    <section>
      <h2>我的帖子</h2>
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error} retry={list.reload} />
      {list.data?.length === 0 && (
        <p className="empty">
          还没有发表过帖子。<a href="/">前往广场</a>
        </p>
      )}
      {list.data?.map((post) => (
        <a
          className="post-link row"
          key={post.id}
          href={`${spacePath(post.space)}?post=${post.id}`}
        >
          <strong className="grow">{post.title || post.summary || "无标题"}</strong>
          <small>
            {spaces.find((room) => room.id === post.space)?.name} · {stamp(post.created)}
          </small>
        </a>
      ))}
    </section>
  );
}

export default function Personal({
  me,
  spaces,
  update,
}: {
  me: Member;
  spaces: Summary[];
  update: (me: Member) => void;
}) {
  const task = useTask();
  const [saved, setSaved] = useState(false);
  const [profile, sync] = useState(me);
  function leave(all: boolean) {
    task.run(async () => {
      await call("signOut", { all });
      for (const key of Object.keys(localStorage))
        if (key.startsWith("draft:")) localStorage.removeItem(key);
      sessionStorage.clear();
      location.replace("/");
    });
  }
  if (location.pathname === "/me/posts") return <Mine spaces={spaces} />;
  return (
    <div className="stack">
      <div className="row">
        <h2>个人资料</h2>
        <a className="end" href="/me/posts">
          我的帖子
        </a>
      </div>
      <ProfilePhoto me={me} update={update} />
      <form
        className="stack short"
        onInput={() => setSaved(false)}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          task.run(async () => {
            const result = await call("editProfile", {
              profileVersion: profile.profileVersion,
              displayName: String(fields.get("displayName")),
              bio: String(fields.get("bio")),
              contacts: String(fields.get("contacts")),
            });
            sync(result);
            update(result);
            setSaved(true);
          });
        }}
      >
        <p>
          真实姓名　{me.realName}　<small>如需更正，请联系组织管理员。</small>
        </p>
        <label>
          显示名
          <input
            name="displayName"
            defaultValue={profile.displayName}
            maxLength={64}
            placeholder={me.realName}
          />
        </label>
        <label>
          简介
          <textarea name="bio" rows={2} defaultValue={profile.bio} maxLength={280} />
        </label>
        <label>
          联系方式 <small>成员可见</small>
          <input name="contacts" defaultValue={profile.contacts} maxLength={512} />
        </label>
        <div className="row">
          <button type="submit" className="primary" disabled={task.busy}>
            保存资料
          </button>
          {saved && <output>已保存资料。</output>}
        </div>
      </form>
      <ErrorText message={task.error} />
      <Theme />
      <details className="block short">
        <summary>访问与备份</summary>
        <p>HQ 按空间权限限制访问。内容没有端到端加密，运维人员有权限访问底层数据。</p>
        <p>HQ 备份帖子、成员资料和文件目录。文件原件只存放在 Google Drive，请另行保存重要原件。</p>
      </details>
      <section className="stack block">
        <h3>登录管理</h3>
        <Email me={me} update={update} />
        <div className="row wrap">
          <button type="button" className="cap" onClick={() => leave(false)}>
            退出当前登录
          </button>
          <button type="button" onClick={() => leave(true)}>
            退出全部登录
          </button>
        </div>
      </section>
    </div>
  );
}
