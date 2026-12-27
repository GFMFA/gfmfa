import { Ban, Check } from "lucide-react";
import { useState } from "react";
import { displayMemberName as nameOf } from "../../store.ts";
import type { PrototypeController } from "../../types.ts";
import { Avatar, initial, Person } from "./Identity.tsx";
import { Posts } from "./Posts.tsx";
import { date, heading, useUI } from "./workspace.ts";

export function Invite({ ctrl }: { ctrl: PrototypeController }) {
  const invite = ctrl.state.invitePreviews.find((i) => i.code === ctrl.state.activeInviteCode);
  const [email, setEmail] = useState("");
  const [activate, next] = useState(false);
  const reasons = {
    expired: "此邀请链接已过期",
    revoked: "此邀请链接已被撤销",
    exhausted: "此邀请链接使用次数已用尽",
  };
  return (
    <main className="va-invite">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (invite?.status !== "valid") return;
          if (!activate) {
            next(true);
            return;
          }
          const data = new FormData(e.currentTarget);
          ctrl.dispatch({
            type: "redeem-invite",
            code: invite.code,
            email,
            realName: String(data.get("real")).trim(),
            displayName: String(data.get("display")).trim(),
          });
        }}
      >
        <svg
          className="va-arch"
          viewBox="0 0 56 56"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path d="M9 47V25a19 19 0 0 1 38 0v22M16 47V25a12 12 0 0 1 24 0v22M4 47h48" />
          <path d="M22 47V25l12-5v27" fill="currentColor" />
        </svg>
        <h1>你收到了一份私密协作家园邀请</h1>
        {invite?.status === "valid" ? (
          <>
            <p>验证本人邮箱后即可加入并查看所属空间。</p>
            <ol className="va-steps">
              <li aria-current={!activate ? "step" : undefined}>
                <span>{activate ? <Check /> : 1}</span>验证邮箱
              </li>
              <li aria-current={activate ? "step" : undefined}>
                <span>2</span>填写姓名
              </li>
            </ol>
            <div className="va-stack" key={activate ? "name" : "email"}>
              {activate ? (
                <>
                  <div className="va-between">
                    <span>{email}</span>
                    <button type="button" onClick={() => next(false)}>
                      修改邮箱
                    </button>
                  </div>
                  <label>
                    真实姓名
                    <input name="real" autoComplete="name" required pattern={".*\\S.*"} />
                  </label>
                  <label>
                    显示名（选填）
                    <input
                      name="display"
                      autoComplete="nickname"
                      placeholder="留空时使用真实姓名"
                    />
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
              <button className="va-primary" type="submit">
                {activate ? "激活账户" : "继续验证邮箱"}
              </button>
            </div>
            <p className="va-note">仅查看此邀请页不会消耗使用次数。</p>
          </>
        ) : (
          <section className="va-invalid" role="status">
            <Ban />
            <h2>{invite ? reasons[invite.status] : "此邀请链接无效"}</h2>
            <p>请联系邀请你加入的组织管理员获取新链接。</p>
          </section>
        )}
      </form>
    </main>
  );
}

const actions = {
  trash: "移入回收站",
  restore: "恢复",
  purge: "永久清除",
  lock: "锁定",
  unlock: "解锁",
  pin: "置顶",
  unpin: "取消置顶",
  archive: "归档",
  unarchive: "取消归档",
  membership: "更新成员",
  visibility: "更改可见性",
};
export function Activity() {
  const { state: s, catchUp, dispatch, go } = useUI();
  return (
    <div className="va-stack">
      {(["direct", "unread"] as const).map((kind) => {
        const items = catchUp.filter((i) => i.kind === kind);
        return (
          <section className="va-inbox" key={kind}>
            <h2 className="va-between">
              {kind === "direct" ? "直接协作" : "订阅未读"}
              <span className="va-note">{items.length}</span>
            </h2>
            {!items.length && <p className="va-note">暂无未读</p>}
            {items.map((i) => {
              const p = s.posts.find((p) => p.id === i.postId);
              return (
                p && (
                  <div className="va-line va-rule" key={i.entryId}>
                    <button
                      type="button"
                      className="va-choice"
                      onClick={() =>
                        go({ spaceId: p.spaceId, tab: "帖子", postId: p.id, anchor: i.entryId })
                      }
                    >
                      <span>
                        {heading(p)}
                        <small>
                          {s.spaces.find((v) => v.id === p.spaceId)?.name} · #{i.seq}
                        </small>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => dispatch({ type: "read", postId: p.id, seq: i.seq })}
                    >
                      标为已读
                    </button>
                  </div>
                )
              );
            })}
          </section>
        );
      })}
      <section className="va-notices">
        <h2>治理通知</h2>
        {!s.notices.length && <p className="va-note">暂无通知</p>}
        {s.notices.map((n) => (
          <div className="va-note" key={n.id}>
            {date(n.at)} · {s.spaces.find((v) => v.id === n.spaceId)?.name} · {actions[n.action]}
          </div>
        ))}
      </section>
    </div>
  );
}
export function Directory() {
  const { actor, searchMembers, open } = useUI();
  const [query, search] = useState("");
  return (
    <div className="va-stack">
      <div className="va-line">
        <input
          type="search"
          placeholder="搜索姓名或拼音"
          aria-label="搜索成员"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {actor?.orgAdmin && (
          <button type="button" onClick={() => open({ kind: "邀请链接" })}>
            邀请成员
          </button>
        )}
      </div>
      {searchMembers(query).map((m) => (
        <button
          type="button"
          className="va-choice"
          key={m.id}
          onClick={() => open({ kind: "成员资料", id: m.id })}
        >
          <span className="va-avatar" data-member={m.id}>
            {initial(m)}
          </span>
          {nameOf(m)}
          {nameOf(m) !== m.realName && <span className="va-note">{m.realName}</span>}
          {m.orgAdmin && <span className="va-end">组织管理员</span>}
        </button>
      ))}
    </div>
  );
}
export function Invitations() {
  const { state: s, dispatch } = useUI();
  return (
    <div className="va-stack">
      <form
        className="va-stack"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          dispatch({
            type: "invite",
            expiresAt: new Date(String(data.get("expires"))).toISOString(),
            maxUses: Number(data.get("uses")) || null,
            note: String(data.get("note")),
          });
        }}
      >
        <label>
          有效期至
          <input
            type="date"
            required
            name="expires"
            defaultValue={new Date(Date.now() + 604800000).toISOString().slice(0, 10)}
          />
        </label>
        <label>
          使用次数
          <input type="number" min="1" name="uses" placeholder="不限" defaultValue="1" />
        </label>
        <input name="note" aria-label="备注" placeholder="备注（选填）" />
        <button type="submit" className="va-primary">
          生成邀请链接
        </button>
      </form>
      {[...s.invites].reverse().map((i) => (
        <section className="va-rule" key={i.id}>
          <div className="va-between">
            {i.note || i.code}
            <span className="va-note">
              {i.usedCount} / {i.maxUses ?? "不限"}
            </span>
          </div>
          {i.expired || i.revoked || i.maxUses === i.usedCount ? (
            <span className="va-note">
              {i.revoked ? "已撤销" : i.expired ? "已过期" : "已用尽"}
            </span>
          ) : (
            <div className="va-line">
              <input
                aria-label="邀请地址"
                readOnly
                onFocus={(e) => e.target.select()}
                value={location.origin + "/?variant=A&invite=" + i.code + "#prototype/day-zero"}
              />
              <button
                type="button"
                onClick={() => dispatch({ type: "revoke-invite", inviteId: i.id })}
              >
                撤销
              </button>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
export function Account() {
  const { actor, state: s, dispatch } = useUI();
  return (
    <div className="va-stack">
      <section className="va-card va-stack">
        <div className="va-line">
          {actor && <Avatar id={actor.id} />}
          <Person id={s.actorId} />
          <span className="va-note">{actor?.bio}</span>
        </div>
        <div className="va-segment">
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
      </section>
      <section className="va-card va-stack">
        <h2>登录会话</h2>
        <div className="va-wrap va-sessions">
          <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "current" })}>
            退出当前设备
          </button>
          <button type="button" onClick={() => dispatch({ type: "sign-out", scope: "all" })}>
            退出全部设备
          </button>
        </div>
      </section>
      <h2>我的帖子</h2>
      <Posts
        posts={s.posts.filter((p) => p.status === "live" && p.entries[0].authorId === s.actorId)}
      />
    </div>
  );
}
