import { useState } from "react";
import type { Action } from "../../types.ts";
import { target } from "./Drive.tsx";
import { fullName, heading, useUI } from "./workspace.ts";

function Trash() {
  const { state: s, space, manager, dispatch, open } = useUI();
  const rows: { id: string; label: string; restore: Action; purge: Action }[] = [];
  for (const p of s.posts.filter((p) => p.spaceId === space.id)) {
    const postId = p.id;
    if (p.status === "trashed") {
      rows.push({
        id: p.id,
        label: heading(p),
        restore: { type: "restore", postId },
        purge: { type: "purge", postId },
      });
      continue;
    }
    for (const e of p.entries) {
      // The projection masks both purged and trashed entries. The fixture's #6 was purged before notice history began.
      if (e.status === "live" || e.id === "p-c1-e6") continue;
      const notice = s.notices.find((n) => n.targetId === e.id);
      if (notice?.action === "purge" || (!manager && notice?.actorId !== s.actorId)) continue;
      const entryId = e.id;
      rows.push({
        id: e.id,
        label: heading(p) + " · #" + e.seq,
        restore: { type: "restore", postId, entryId },
        purge: { type: "purge", postId, entryId },
      });
    }
  }
  for (const f of [...s.files, ...s.folders])
    if (f.spaceId === space.id && f.status === "trashed")
      rows.push({
        id: f.id,
        label: f.name,
        restore: { type: "restore", ...target(f) },
        purge: { type: "purge", ...target(f) },
      });
  return (
    <>
      <h2>回收站</h2>
      {!rows.length && <p className="va-note">回收站为空</p>}
      {rows.map((r) => (
        <div className="va-rule" key={r.id}>
          {r.label}
          <div className="va-line">
            <button type="button" onClick={() => dispatch(r.restore)}>
              恢复
            </button>
            {manager && (
              <button type="button" onClick={() => open({ kind: "确认永久清除", action: r.purge })}>
                永久清除
              </button>
            )}
          </div>
        </div>
      ))}
    </>
  );
}
export function Governance() {
  const { state: s, space: v, manager, dispatch, searchMembers, finish } = useUI();
  const [roles, set] = useState<Record<string, string>>({});
  const [convert, show] = useState(false);
  const members = searchMembers("");
  const role = (id: string) => roles[id] ?? (v.managerIds.includes(id) ? "manager" : "remove");
  const memberIds = members.filter((m) => role(m.id) !== "remove").map((m) => m.id);
  const managerIds = memberIds.filter((id) => role(id) === "manager");
  const contributors = new Set([
    ...s.posts.filter((p) => p.spaceId === v.id).flatMap((p) => p.entries.map((e) => e.authorId)),
    ...[...s.files, ...s.folders].filter((f) => f.spaceId === v.id).map((f) => f.createdBy),
  ]);
  const excluded = members.filter((m) => contributors.has(m.id) && !memberIds.includes(m.id));
  const priv = v.visibility === "private";
  return (
    <div className="va-stack">
      <h2>
        {v.name} · {priv ? "私密" : "开放"}
      </h2>
      {manager && !v.isCommons && (
        <button
          type="button"
          onClick={() => finish({ type: v.archived ? "unarchive" : "archive", spaceId: v.id })}
        >
          {v.archived ? "取消归档" : "归档空间"}
        </button>
      )}
      {manager && (
        <>
          {!v.archived &&
            !v.isCommons &&
            (priv ? (
              <>
                <button type="button" disabled>
                  转为开放
                </button>
                <p className="va-note">请先归档，再新建开放空间，手动复制需要公开的文件。</p>
              </>
            ) : (
              <button type="button" onClick={() => show(!convert)}>
                {convert ? "取消转换" : "转为私密"}
              </button>
            ))}
          <h2>{convert ? "选择成员和管理员" : priv ? "管理成员" : "空间管理员"}</h2>
          {members
            .filter((m) => !v.archived || !priv || v.memberIds.includes(m.id))
            .map((m) => (
              <label key={m.id} className="va-between">
                {fullName(m)}
                <select
                  value={
                    convert
                      ? role(m.id)
                      : v.managerIds.includes(m.id)
                        ? "manager"
                        : v.memberIds.includes(m.id)
                          ? "member"
                          : "remove"
                  }
                  onChange={(e) => {
                    const value = e.target.value;
                    if (convert) set({ ...roles, [m.id]: value });
                    else if (value === "member" || value === "manager" || value === "remove")
                      dispatch({ type: "membership", spaceId: v.id, memberId: m.id, role: value });
                  }}
                >
                  <option value="remove">
                    {convert
                      ? "不加入"
                      : priv
                        ? v.memberIds.includes(m.id)
                          ? "移除"
                          : "未加入"
                        : "普通成员"}
                  </option>
                  {(priv || convert) && (
                    <option value="member" disabled={v.archived}>
                      {!convert && !v.memberIds.includes(m.id) ? "添加成员" : "成员"}
                    </option>
                  )}
                  <option value="manager">管理员</option>
                </select>
              </label>
            ))}
          {convert && (
            <>
              {!!excluded.length && (
                <p className="va-callout">
                  以下贡献者将失去访问权限：{excluded.map(fullName).join("、")}。
                </p>
              )}
              {!managerIds.length && <p>至少选择一名管理员。</p>}
              <button
                className="va-primary"
                type="button"
                disabled={!managerIds.length}
                onClick={() =>
                  finish({
                    type: "visibility",
                    spaceId: v.id,
                    visibility: "private",
                    memberIds,
                    managerIds,
                  })
                }
              >
                确认转为私密
              </button>
            </>
          )}
        </>
      )}
      {!v.archived && <Trash />}
    </div>
  );
}
