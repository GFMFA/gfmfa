import { ChevronRight, CircleOff } from "lucide-react";
import { useState } from "react";
import type { PrototypeController } from "../../types.ts";
import { Posts } from "./Posts.tsx";
import { Author, Avatar, date, excerpt, headline, name, useStudio } from "./studio.tsx";

export function Invite({ ctrl }: { ctrl: PrototypeController }) {
  const invite = ctrl.state.invitePreviews.find((i) => i.code === ctrl.state.activeInviteCode);
  const [email, setEmail] = useState("");
  const [next, setNext] = useState(false);
  const unavailable = {
    expired: "邀请链接已过期",
    revoked: "邀请链接已撤销",
    exhausted: "邀请名额已用尽",
  };
  return (
    <main className="vc-center">
      <section className="vc-card vc-stack">
        <svg
          className="vc-seal"
          viewBox="0 0 64 64"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <circle cx="32" cy="32" r="29" />
          <path d="M18 46V30a14 14 0 0 1 28 0v16M12 46h40M24 46V30a8 8 0 0 1 16 0v16" />
          <path d="M32 27v10m-5-5h10" strokeLinecap="round" />
          <path d="M26 51h12" />
        </svg>
        <h1>受邀加入私密协作家园</h1>
        {invite?.status === "valid" ? (
          <>
            <div className="vc-steps">
              <span aria-current={!next ? "step" : undefined}>
                <b>1</b>验证邮箱
              </span>
              <ChevronRight />
              <span aria-current={next ? "step" : undefined}>
                <b>2</b>填写姓名
              </span>
            </div>
            <form
              key={String(next)}
              className="vc-stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (!next) {
                  setNext(true);
                  return;
                }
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
                  <div className="vc-line">
                    <span className="vc-grow">{email}</span>
                    <button type="button" className="vc-inline" onClick={() => setNext(false)}>
                      修改邮箱
                    </button>
                  </div>
                  <label>
                    真实姓名
                    <input name="real" autoComplete="name" required pattern=".*\S.*" />
                  </label>
                  <label>
                    显示名（选填）
                    <input name="display" autoComplete="nickname" />
                  </label>
                </>
              ) : (
                <label>
                  邮箱
                  <input
                    required
                    type="email"
                    autoComplete="email"
                    placeholder="name@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
              )}
              <button type="submit" className="vc-primary">
                {next ? "激活账号" : "发送验证并继续"}
              </button>
              {!next && <small>预览此页不会消耗邀请名额。</small>}
            </form>
          </>
        ) : (
          <div className="vc-unavailable" role="status">
            <CircleOff />
            <h2>{invite ? unavailable[invite.status] : "邀请链接无效"}</h2>
            <p>请联系邀请人，获取新的邀请链接。</p>
          </div>
        )}
      </section>
    </main>
  );
}
export function Directory() {
  const { searchMembers } = useStudio();
  const [query, setQuery] = useState("");
  const people = searchMembers(query);
  return (
    <div className="vc-stack">
      <input
        type="search"
        placeholder="搜索显示名、真实姓名或拼音"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="vc-group">
        {people.map((m) => (
          <div className="vc-row" key={m.id}>
            <Avatar id={m.id} />
            <Author id={m.id} />
            <small className="vc-grow">{m.realName}</small>
            {m.orgAdmin && <small>组织管理员</small>}
          </div>
        ))}
        {!people.length && <small>未找到成员</small>}
      </div>
    </div>
  );
}
export function Links() {
  const { state: s, dispatch } = useStudio();
  return (
    <div className="vc-stack">
      <form
        className="vc-stack"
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
          <input name="days" type="number" defaultValue="7" min="1" max="365" required />
        </label>
        <label>
          使用次数
          <input name="uses" type="number" min="1" placeholder="不限" />
        </label>
        <button type="submit" className="vc-primary">
          生成邀请链接
        </button>
      </form>
      {[...s.invites].reverse().map((i) => (
        <div key={i.id}>
          <small>
            {i.note} 已使用 {i.usedCount} 次 ·{" "}
            {i.revoked
              ? "已撤销"
              : i.expired
                ? "已过期"
                : i.maxUses && i.usedCount >= i.maxUses
                  ? "已用尽"
                  : date(i.expiresAt) + " 到期"}
          </small>
          {!i.revoked && !i.expired && (!i.maxUses || i.usedCount < i.maxUses) && (
            <div className="vc-line">
              <input
                readOnly
                onFocus={(e) => e.target.select()}
                value={
                  location.origin +
                  "/?variant=C&invite=" +
                  encodeURIComponent(i.code) +
                  "#prototype/day-zero"
                }
              />
              <button
                type="button"
                onClick={() => dispatch({ type: "revoke-invite", inviteId: i.id })}
              >
                撤销
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
export function Personal() {
  const { state: s, dispatch } = useStudio();
  return (
    <>
      <div className="vc-group">
        <div className="vc-row">
          <Avatar id={s.actorId} />
          <Author id={s.actorId} />
        </div>
        <div className="vc-row vc-wrap">
          <strong className="vc-grow">外观</strong>
          {(["system", "light", "dark"] as const).map((theme, i) => (
            <button
              type="button"
              key={theme}
              aria-pressed={s.theme === theme}
              onClick={() => dispatch({ type: "theme", theme })}
            >
              {["跟随系统", "浅色", "深色"][i]}
            </button>
          ))}
        </div>
      </div>
      <section className="vc-group vc-security">
        <h2>会话安全</h2>
        <div className="vc-wrap">
          <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "current" })}>
            退出当前设备
          </button>
          <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "all" })}>
            退出全部设备
          </button>
        </div>
      </section>
      <h2>我的帖子</h2>
      <Posts posts={s.posts.filter((p) => p.entries[0]?.authorId === s.actorId)} mine />
    </>
  );
}
export function Activity() {
  const { catchUp, state: s, go, dispatch } = useStudio();
  const actions = {
    trash: "移入回收站",
    restore: "恢复",
    purge: "永久清除",
    lock: "锁定",
    unlock: "解锁",
    archive: "归档",
    unarchive: "取消归档",
    pin: "置顶",
    unpin: "取消置顶",
    membership: "调整成员",
    visibility: "调整可见性",
  };
  return (
    <div className="vc-stack">
      {(["direct", "unread"] as const).map((kind) => {
        const items = catchUp.filter((i) => i.kind === kind);
        return (
          <section key={kind}>
            <h2>{kind === "direct" ? "直接协作" : "订阅未读"}</h2>
            <div className="vc-group">
              {!items.length && <small>没有未读消息</small>}
              {items.map((i) => {
                const post = s.posts.find((p) => p.id === i.postId);
                const entry = post?.entries.find((e) => e.id === i.entryId);
                if (!post || !entry) return null;
                return (
                  <button
                    type="button"
                    className="vc-event"
                    key={entry.id}
                    onClick={() => {
                      dispatch({ type: "read", postId: post.id, seq: i.seq });
                      go({ space: i.spaceId, post: post.id, entry: entry.id });
                    }}
                  >
                    <span className="vc-pill vc-truncate">
                      {s.spaces.find((v) => v.id === i.spaceId)?.name}
                    </span>
                    <strong className="vc-truncate">{headline(post, s)}</strong>
                    <small className="vc-truncate">
                      {name(s, entry.authorId)} · #{i.seq}　{excerpt(entry, s)}
                    </small>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
      <h2 className="vc-muted">治理通知</h2>
      {!s.notices.length && <small>暂无治理通知</small>}
      {s.notices.map((n) => (
        <small key={n.id}>
          {date(n.at)} · {s.spaces.find((v) => v.id === n.spaceId)?.name} · {name(s, n.actorId)} ·{" "}
          {actions[n.action]} ·{" "}
          {
            { post: "帖子", entry: "楼层", file: "文件", folder: "文件夹", space: "空间" }[
              n.targetKind
            ]
          }
        </small>
      ))}
    </div>
  );
}
