import { useLayoutEffect, useRef, useState } from "react";
import type { Member } from "../records.ts";
import { Resend } from "./Admission.tsx";
import { call, useLoad, useTask } from "./api.ts";
import { ErrorText, Loading } from "./Controls.tsx";
import { PostLink } from "./PostList.tsx";
import { ProfilePhoto } from "./Profiles.tsx";
import { useLocation } from "./router.ts";
import { deviceStorage, useReturnScroll } from "./session.ts";
import type { Summary } from "./ui.tsx";
import { glideHandlers } from "./ui.tsx";
import "./identity.css";

type Settings = { me: Member; update: React.Dispatch<React.SetStateAction<Member>> };

function Email({ me, update }: Settings) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (!editing && returning.current) trigger.current?.focus();
    returning.current = editing;
  }, [editing]);
  if (!editing)
    return (
      <div className="row wrap account-address">
        <span>{me.email}</span>
        <button type="button" ref={trigger} className="link" onClick={() => setEditing(true)}>
          更换邮箱
        </button>
      </div>
    );
  return <ChangeEmail me={me} update={update} close={() => setEditing(false)} />;
}

function showEmailStep(input: HTMLInputElement | null) {
  input?.form?.scrollIntoView({ block: "nearest" });
  input?.focus();
}

function ChangeEmail({ me, update, close }: Settings & { close: () => void }) {
  const task = useTask();
  const [sent, setSent] = useState<{ email: string; at: number }>();
  async function send(email: string) {
    await call("startChange", { email });
    setSent({ email, at: Date.now() });
  }
  return (
    <form
      key={sent?.at}
      className="stack change-email"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const field = (name: string) => String(form.get(name) ?? "").trim();
        task.run(async () => {
          if (!sent) return send(field("email").toLowerCase());
          await call("changeEmail", { oldCode: field("old"), newCode: field("next") });
          update((current) => ({ ...current, email: sent.email }));
          close();
        });
      }}
    >
      {sent ? (
        <>
          <p>请在 10 分钟内填写两组验证码。</p>
          <label>
            原邮箱验证码
            <span id="previous-email">{me.email}</span>
            <input
              ref={showEmailStep}
              aria-label="原邮箱验证码"
              aria-describedby="previous-email"
              name="old"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              readOnly={task.busy}
              required
            />
          </label>
          <label>
            新邮箱验证码
            <span id="new-email">{sent.email}</span>
            <input
              aria-label="新邮箱验证码"
              aria-describedby="new-email"
              name="next"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              readOnly={task.busy}
              required
            />
          </label>
        </>
      ) : (
        <>
          <p>需验证原邮箱和新邮箱。无法使用原邮箱时，请联系组织管理员。</p>
          <p className="muted">原邮箱　{me.email}</p>
          <label>
            新邮箱
            <input ref={showEmailStep} name="email" type="email" readOnly={task.busy} required />
          </label>
        </>
      )}
      <ErrorText message={task.error} />
      <div className="row wrap code-actions">
        <button type="submit" className="primary" disabled={task.busy}>
          {sent ? "确认更换" : "获取验证码"}
        </button>
        <button type="button" disabled={task.busy} onClick={close}>
          取消
        </button>
        {sent && <Resend busy={task.busy} send={() => task.run(() => send(sent.email))} />}
      </div>
    </form>
  );
}

function Theme() {
  const [theme, setTheme] = useState(
    () => deviceStorage(() => localStorage.getItem("theme")) ?? "light dark",
  );
  return (
    <fieldset className="appearance">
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
                  deviceStorage(() => localStorage.setItem("theme", key));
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
  const glide = glideHandlers("a.post-link");
  useReturnScroll(!!list.data);
  return (
    <section className="my-posts">
      <div className="row post-head">
        <a href="/me">
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M10 3 5 8l5 5" />
          </svg>
          个人资料
        </a>
      </div>
      <h2>我的帖子</h2>
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error} retry={list.reload} />
      {list.data?.length === 0 && (
        <p className="empty">
          还没有发表过帖子。
          <a className="link" href="/">
            前往广场
          </a>
        </p>
      )}
      {list.data && list.data.length > 0 && (
        <div className="post-list glide-y" {...glide}>
          {list.data.map((post) => (
            <PostLink
              key={post.id}
              post={post}
              context={spaces.find((space) => space.id === post.space)?.name}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function editable({ profileVersion, displayName, bio, contacts }: Member) {
  return { profileVersion, displayName, bio, contacts };
}

export default function Personal({
  me,
  spaces,
  update,
}: {
  me: Member;
  spaces: Summary[];
  update: Settings["update"];
}) {
  const loc = useLocation();
  const task = useTask();
  const [saved, setSaved] = useState<number>();
  const signOut = useTask();
  const [draft, edit] = useState<ReturnType<typeof editable>>();
  const profile = draft ?? editable(me);
  function leave(all: boolean) {
    signOut.run(async () => {
      await call("signOut", { all });
      window.dispatchEvent(new Event("hq-session-ended"));
    });
  }
  if (loc.pathname === "/me/posts") return <Mine spaces={spaces} />;
  return (
    <div className="stack profile-settings">
      <div className="row identity-head">
        <h2>个人资料</h2>
        <a className="end" href="/me/posts">
          我的帖子
        </a>
      </div>
      <ProfilePhoto me={me} update={update} />
      <form
        className="stack profile-fields"
        onSubmit={(event) => {
          event.preventDefault();
          task.run(async () => {
            const result = await call("editProfile", profile);
            edit(undefined);
            update((current) =>
              current.profileVersion > result.profileVersion
                ? current
                : { ...current, ...editable(result) },
            );
            setSaved(result.profileVersion);
          });
        }}
      >
        <label>
          显示名 <small>留空用实名</small>
          <input
            name="displayName"
            value={profile.displayName}
            readOnly={task.busy}
            onChange={(event) => edit({ ...profile, displayName: event.target.value })}
            maxLength={64}
            placeholder={me.realName}
          />
        </label>
        <label>
          简介
          <textarea
            name="bio"
            rows={2}
            value={profile.bio}
            readOnly={task.busy}
            onChange={(event) => edit({ ...profile, bio: event.target.value })}
            maxLength={280}
          />
        </label>
        <label>
          联系方式 <small>选填，成员可见</small>
          <input
            name="contacts"
            value={profile.contacts}
            readOnly={task.busy}
            onChange={(event) => edit({ ...profile, contacts: event.target.value })}
            maxLength={512}
          />
        </label>
        <ErrorText message={task.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={task.busy}>
            保存资料
          </button>
          {!draft && saved === me.profileVersion && <output>已保存资料。</output>}
        </div>
      </form>
      <Theme />
      <section className="stack logins">
        <h3>登录管理</h3>
        <Email key={me.email} me={me} update={update} />
        <ErrorText message={signOut.error} />
        <div className="row wrap sign-outs">
          <button type="button" disabled={signOut.busy} onClick={() => leave(false)}>
            退出当前登录
          </button>
          <button type="button" disabled={signOut.busy} onClick={() => leave(true)}>
            退出全部登录
          </button>
        </div>
      </section>
      <details className="profile-notes">
        <summary>访问与备份</summary>
        <p>HQ 按空间权限限制访问。内容没有端到端加密，运维人员有权限访问底层数据。</p>
        <p>HQ 备份帖子、成员资料和文件目录。文件原件只存放在 Google Drive，请另行保存重要原件。</p>
      </details>
    </div>
  );
}
