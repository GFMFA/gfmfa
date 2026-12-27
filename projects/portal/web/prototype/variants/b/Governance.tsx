import { type ReactNode, useState } from "react";
import { displayMemberName as name } from "../../store.ts";
import type { Action } from "../../types.ts";
import { Confirm } from "./Common.tsx";
import { asRef, by, date, headline, type Item, type Story, useDesk } from "./desk.ts";

export function Activity() {
  const { ctrl, s, read, dispatch } = useDesk();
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
    <>
      {(["direct", "unread"] as const).map((k) => {
        const rows = ctrl.catchUp.filter((i) => i.kind === k);
        return (
          <section key={k}>
            <h2>{k === "direct" ? "直接协作" : "订阅未读"}</h2>
            {!rows.length && <p>暂无未读</p>}
            {rows.map((i) => {
              const p = s.posts.find((p) => p.id === i.postId);
              return (
                p && (
                  <div className="vb-row" key={i.entryId}>
                    <button type="button" onClick={() => read(p, i.entryId)}>
                      {headline(p, s)} #{i.seq}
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
      <h2>治理通知</h2>
      {s.notices.map((n) => (
        <p className="vb-meta" key={n.id}>
          {date(n.at)} · {by(s, n.actorId)} · {actions[n.action]} ·{" "}
          {
            { post: "帖子", entry: "发言", file: "文件", folder: "文件夹", space: "空间" }[
              n.targetKind
            ]
          }
        </p>
      ))}
    </>
  );
}
export function Manage() {
  const { s, ctrl, space: v, manager, dispatch } = useDesk();
  const [members, setMembers] = useState<string[]>([...v.managerIds]);
  const [managers, setManagers] = useState<string[]>([...v.managerIds]);
  const spaceId = v.id;
  const privateSpace = v.visibility === "private";
  const posts = s.posts.filter((p) => p.spaceId === spaceId);
  const items = [...s.folders, ...s.files].filter((f) => f.spaceId === spaceId);
  const contributors = new Set([
    ...posts.flatMap((p) => p.entries.map((e) => e.authorId)),
    ...items.map((f) => f.createdBy),
  ]);
  const active = ctrl.searchMembers("");
  const excluded = active.filter((m) => contributors.has(m.id) && !members.includes(m.id));
  return (
    <>
      <h2>空间设置</h2>
      <p>
        {privateSpace ? "私密空间" : "开放空间"}
        {v.archived ? " · 已归档" : ""}
      </p>
      {manager && (
        <>
          {!v.isCommons && (
            <Confirm
              label={v.archived ? "取消归档" : "归档空间"}
              run={() => dispatch({ type: v.archived ? "unarchive" : "archive", spaceId })}
            />
          )}
          {!v.isCommons &&
            !v.archived &&
            (privateSpace ? (
              <>
                <button type="button" disabled>
                  转为开放
                </button>
                <p>请先归档，再新建开放空间并手动复制文件。</p>
              </>
            ) : (
              <details>
                <summary>转为私密</summary>
                {active.map((m) => (
                  <div className="vb-row" key={m.id}>
                    {name(m)}（{m.realName}）
                    <select
                      aria-label={`${m.realName} 的权限`}
                      value={
                        managers.includes(m.id)
                          ? "manager"
                          : members.includes(m.id)
                            ? "member"
                            : "none"
                      }
                      onChange={(e) => {
                        const role = e.target.value;
                        setMembers([
                          ...members.filter((id) => id !== m.id),
                          ...(role === "none" ? [] : [m.id]),
                        ]);
                        setManagers([
                          ...managers.filter((id) => id !== m.id),
                          ...(role === "manager" ? [m.id] : []),
                        ]);
                      }}
                    >
                      <option value="none">不加入</option>
                      <option value="member">成员</option>
                      <option value="manager">管理员</option>
                    </select>
                  </div>
                ))}
                {!!excluded.length && (
                  <p className="vb-note">
                    以下贡献者将失去访问权限：{excluded.map((m) => m.realName).join("、")}。
                  </p>
                )}
                {managers.length ? (
                  <Confirm
                    label="转为私密"
                    run={() =>
                      dispatch({
                        type: "visibility",
                        spaceId,
                        visibility: "private",
                        memberIds: members,
                        managerIds: managers,
                      })
                    }
                  />
                ) : (
                  <p>请至少选择一名管理员。</p>
                )}
              </details>
            ))}
          <details>
            <summary>{privateSpace ? "添加和管理成员" : "管理空间管理员"}</summary>
            {active
              .filter((m) => !v.archived || !privateSpace || v.memberIds.includes(m.id))
              .map((m) => {
                const admin = v.managerIds.includes(m.id);
                const member = !privateSpace || v.memberIds.includes(m.id);
                function role(role: "manager" | "member" | "remove") {
                  dispatch({ type: "membership", role, memberId: m.id, spaceId });
                }
                return (
                  <div className="vb-row" key={m.id}>
                    <span>
                      {name(m)}（{m.realName}）{admin && " · 管理员"}
                    </span>
                    {!member && (
                      <button type="button" onClick={() => role("member")}>
                        添加成员
                      </button>
                    )}
                    {!admin ? (
                      <button type="button" onClick={() => role("manager")}>
                        设为管理员
                      </button>
                    ) : (
                      !v.archived && (
                        <button type="button" onClick={() => role("member")}>
                          取消管理员
                        </button>
                      )
                    )}
                    {privateSpace && member && <Confirm label="移除" run={() => role("remove")} />}
                  </div>
                );
              })}
          </details>
        </>
      )}
      <h2>回收站</h2>
      {v.archived ? <p>取消归档后可恢复内容。</p> : <Trash posts={posts} items={items} />}
    </>
  );
}
function Trash({ posts, items }: { posts: Story[]; items: Item[] }) {
  const { s, manager, dispatch } = useDesk();
  const rows: ReactNode[] = [];
  function row(id: string, label: string, action: (type: "restore" | "purge") => Action) {
    rows.push(
      <div key={id} className="vb-row">
        <span>{label}</span>
        <button type="button" onClick={() => dispatch(action("restore"))}>
          恢复
        </button>
        {manager && <Confirm label="永久清除" run={() => dispatch(action("purge"))} />}
      </div>,
    );
  }
  for (const p of posts) {
    if (p.status === "trashed") {
      row(p.id, headline(p, s), (type) => ({ type, postId: p.id }));
      continue;
    }
    for (const e of p.entries) {
      if (e.status === "live") continue;
      // The projection redacts both kinds of unavailable entry. Only #2 starts in Trash.
      const last = s.notices.find((n) => n.targetKind === "entry" && n.targetId === e.id);
      if (
        (last ? last.action === "trash" : e.id === "p-c1-e2") &&
        (manager || (!p.locked && last?.actorId === s.actorId))
      )
        row(e.id, `${headline(p, s)} · #${e.seq}`, (type) => ({
          type,
          postId: p.id,
          entryId: e.id,
        }));
    }
  }
  for (const item of items)
    if (item.status === "trashed")
      row(item.id, item.name, (type) => ({
        type,
        targetKind: asRef(item).targetKind,
        targetId: item.id,
      }));
  return rows.length ? rows : <p>回收站为空</p>;
}
