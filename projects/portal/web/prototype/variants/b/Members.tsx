import { useState } from "react";
import { displayMemberName as name } from "../../store.ts";
import { Author, Confirm } from "./Common.tsx";
import { date, type Props, person, useDesk } from "./desk.ts";
import { Posts } from "./Posts.tsx";

export function Invite({ ctrl }: Props) {
  const invite = ctrl.state.invitePreviews.find((i) => i.code === ctrl.state.activeInviteCode);
  const [email, setEmail] = useState("");
  const [next, setNext] = useState(false);
  const invalid = {
    expired: "邀请链接已过期",
    revoked: "邀请链接已撤销",
    exhausted: "邀请链接的使用次数已用尽",
  };
  return (
    <main className="vb-invite">
      <svg
        className="vb-portal"
        aria-hidden="true"
        viewBox="0 0 40 40"
        fill="none"
        stroke="currentColor"
      >
        <path d="M5 34V6h25v28M1 34h38M12 34V12l11-3v25M30 16h6v18" />
        <circle cx="19" cy="22" r="1.5" fill="currentColor" />
      </svg>
      <h1>验证邮箱，进入私密协作空间</h1>
      {invite?.status !== "valid" ? (
        <div role="status" className="vb-note">
          <strong>{invite ? invalid[invite.status] : "邀请链接无效"}</strong>
          <p>请联系邀请人，获取新的邀请链接。</p>
        </div>
      ) : (
        <>
          <div className="vb-steps">
            <span aria-current={!next ? "step" : undefined}>01 验证邮箱</span> ·
            <span aria-current={next ? "step" : undefined}>02 设置姓名</span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!next) return setNext(true);
              const data = new FormData(e.currentTarget);
              ctrl.dispatch({
                type: "redeem-invite",
                code: invite.code,
                email,
                realName: String(data.get("real")),
                displayName: String(data.get("display")),
              });
            }}
          >
            {next ? (
              <>
                <p>{email}</p>
                <label>
                  真实姓名
                  <input required pattern=".*\S.*" name="real" />
                </label>
                <label>
                  显示名（选填）
                  <input name="display" />
                </label>
                <button type="submit" className="vb-primary">
                  激活账号
                </button>
              </>
            ) : (
              <>
                <label>
                  邮箱
                  <input
                    required
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <button type="submit" className="vb-primary">
                  验证并继续
                </button>
              </>
            )}
          </form>
          <p className="vb-meta">打开邀请链接不会消耗名额，完成激活后才计次。</p>
        </>
      )}
    </main>
  );
}
export function Profile({ id }: { id: string }) {
  const { s, ctrl, dispatch } = useDesk();
  const m = person(s, id);
  return (
    m && (
      <>
        <h2>{name(m)}</h2>
        <p>真实姓名：{m.realName}</p>
        <p>{m.bio}</p>
        {m.status === "deactivated" ? (
          <p>已停用</p>
        ) : (
          ctrl.actor?.orgAdmin &&
          id !== s.actorId && (
            <Confirm label="停用成员" run={() => dispatch({ type: "deactivate", memberId: id })} />
          )
        )}
      </>
    )
  );
}
export function People() {
  const { ctrl, show } = useDesk();
  const [q, search] = useState("");
  return (
    <>
      {ctrl.actor?.orgAdmin && (
        <button type="button" className="vb-link" onClick={() => show("邀请成员")}>
          邀请成员
        </button>
      )}
      <input
        aria-label="查找成员"
        placeholder="搜索姓名或拼音"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      {ctrl.searchMembers(q).map((m) => (
        <div className="vb-row" key={m.id}>
          <Author id={m.id} />
          <span className="vb-meta">{m.realName}</span>
          {m.orgAdmin && <span>组织管理员</span>}
        </div>
      ))}
    </>
  );
}
export function Links() {
  const { s, dispatch } = useDesk();
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          dispatch({
            type: "invite",
            expiresAt: new Date(Date.now() + Number(data.get("days")) * 86400000).toISOString(),
            maxUses: Number(data.get("uses")) || null,
          });
        }}
      >
        <label>
          有效天数
          <input required type="number" min="1" max="365" defaultValue="7" name="days" />
        </label>
        <label>
          使用次数（留空不限）
          <input type="number" min="1" defaultValue="1" name="uses" />
        </label>
        <button className="vb-primary" type="submit">
          生成邀请链接
        </button>
      </form>
      {[...s.invites].reverse().map((i) => {
        const url = new URL(location.href);
        url.searchParams.set("invite", i.code);
        url.searchParams.delete("embedded");
        url.searchParams.set("variant", "B");
        return (
          <section key={i.id}>
            <h2>{i.note ?? i.code}</h2>
            <p>
              {date(i.expiresAt)} 到期 · 已使用 {i.usedCount} 次
            </p>
            {i.revoked ? (
              "已撤销"
            ) : (
              <>
                <input
                  readOnly
                  aria-label="邀请链接"
                  onFocus={(e) => e.target.select()}
                  value={url.href}
                />
                <button
                  type="button"
                  onClick={() => dispatch({ type: "revoke-invite", inviteId: i.id })}
                >
                  撤销链接
                </button>
              </>
            )}
          </section>
        );
      })}
    </>
  );
}
export function Personal() {
  const { s, dispatch } = useDesk();
  return (
    <>
      <div className="vb-identity">
        <Author id={s.actorId} />
        <div className="vb-segment">
          {(["system", "light", "dark"] as const).map((theme, i) => (
            <button
              key={theme}
              type="button"
              aria-pressed={s.theme === theme}
              onClick={() => dispatch({ type: "theme", theme })}
            >
              {["跟随系统", "浅色", "深色"][i]}
            </button>
          ))}
        </div>
      </div>
      <h2>设备会话</h2>
      <div className="vb-actions vb-sessions">
        <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "current" })}>
          退出当前设备
        </button>
        <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "all" })}>
          退出全部设备
        </button>
      </div>
      <h2>我的帖子</h2>
      <Posts posts={s.posts.filter((p) => p.entries[0]?.authorId === s.actorId)} />
    </>
  );
}
