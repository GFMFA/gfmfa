import { useState } from "react";
import { displayMemberName } from "../../store.ts";
import { type Action, canManageSpace, type State } from "../../types.ts";
import { targetOf } from "./Drive.tsx";
import { headline, type Room, useStudio } from "./studio.tsx";

export function hasTrash(s: State, v: Room) {
  return [...s.posts, ...s.files, ...s.folders].some(
    (f) => f.spaceId === v.id && f.status === "trashed",
  );
}
export function Manage() {
  const { room: v, state: s, open, dispatch, send, searchMembers } = useStudio();
  const [query, setQuery] = useState("");
  const manager = canManageSpace(v.id, s);
  const spaceId = v.id;
  const privateRoom = v.visibility === "private";
  return (
    <div className="vc-stack">
      {manager && (
        <>
          {!v.isCommons && (
            <>
              <button
                type="button"
                onClick={() => send({ type: v.archived ? "unarchive" : "archive", spaceId })}
              >
                {v.archived ? "取消归档" : "归档空间"}
              </button>
              {privateRoom ? (
                <>
                  <button type="button" disabled>
                    转为开放空间
                  </button>
                  <small>请先归档，再新建开放空间并复制所需文件。</small>
                </>
              ) : (
                !v.archived && (
                  <button
                    type="button"
                    onClick={() => open({ title: "转为私密空间", content: <Privatize /> })}
                  >
                    转为私密空间
                  </button>
                )
              )}
            </>
          )}
          <h2>{privateRoom ? "管理成员" : "管理空间管理员"}</h2>
          <input
            type="search"
            placeholder="搜索成员"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {searchMembers(query).map((m) => {
            const admitted = v.memberIds.includes(m.id);
            const manages = v.managerIds.includes(m.id);
            if (privateRoom && v.archived && !admitted) return null;
            return (
              <div key={m.id} className="vc-line">
                <span className="vc-grow">
                  {displayMemberName(m)} · {m.realName}
                </span>
                <select
                  aria-label={m.realName + " 的权限"}
                  className="vc-role"
                  value={manages ? "manager" : admitted ? "member" : "remove"}
                  onChange={(e) => {
                    const role = e.target.value;
                    if (role === "manager" || role === "member" || role === "remove")
                      dispatch({ type: "membership", spaceId, memberId: m.id, role });
                  }}
                >
                  <option value="remove">
                    {privateRoom
                      ? admitted
                        ? "移除成员"
                        : "未加入"
                      : manages
                        ? "撤销管理"
                        : "普通成员"}
                  </option>
                  {privateRoom && (!v.archived || !manages) && (
                    <option value="member">{admitted ? "成员" : "添加成员"}</option>
                  )}
                  <option value="manager">空间管理员</option>
                </select>
              </div>
            );
          })}
        </>
      )}
      <h2>回收站</h2>
      {s.posts
        .filter((p) => p.spaceId === v.id)
        .map((p) =>
          p.status === "trashed" ? (
            <Trash key={p.id} label={headline(p, s)} action={{ type: "restore", postId: p.id }} />
          ) : (
            manager &&
            p.entries
              .filter((e) => e.status === "trashed")
              .map((e) => (
                <Trash
                  key={e.id}
                  label={headline(p, s) + " #" + e.seq}
                  action={{ type: "restore", postId: p.id, entryId: e.id }}
                />
              ))
          ),
        )}
      {[...s.folders, ...s.files]
        .filter((f) => f.spaceId === v.id && f.status === "trashed")
        .map((f) => (
          <Trash key={f.id} label={f.name} action={{ type: "restore", ...targetOf(f) }} />
        ))}
    </div>
  );
}
function Trash({
  label,
  action,
}: {
  label: string;
  action: Extract<Action, { type: "restore" | "trash" | "purge" | "rename" | "move" }>;
}) {
  const { state: s, room, dispatch } = useStudio();
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="vc-line">
      <span className="vc-grow">{label}</span>
      {!room.archived && (
        <>
          <button type="button" onClick={() => (confirm ? setConfirm(false) : dispatch(action))}>
            {confirm ? "取消" : "恢复"}
          </button>
          {canManageSpace(room.id, s) && (
            <button
              type="button"
              onClick={() => (confirm ? dispatch({ ...action, type: "purge" }) : setConfirm(true))}
            >
              {confirm ? "确认清除" : "永久清除"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
function Privatize() {
  const { state: s, room: v, send, searchMembers } = useStudio();
  const [roles, setRoles] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (v.managerIds.length ? v.managerIds : [s.actorId]).map((id) => [id, "manager"]),
    ),
  );
  const people = searchMembers("");
  const memberIds = people.filter((m) => roles[m.id] && roles[m.id] !== "none").map((m) => m.id);
  const managerIds = memberIds.filter((id) => roles[id] === "manager");
  const contributors = new Set([
    ...s.posts.filter((p) => p.spaceId === v.id).flatMap((p) => p.entries.map((e) => e.authorId)),
    ...[...s.folders, ...s.files].filter((f) => f.spaceId === v.id).map((f) => f.createdBy),
  ]);
  const excluded = people.filter((m) => contributors.has(m.id) && !memberIds.includes(m.id));
  return (
    <div className="vc-stack">
      {people.map((m) => (
        <label key={m.id} className="vc-line">
          <span className="vc-grow">
            {displayMemberName(m)} · {m.realName}
          </span>
          <select
            className="vc-role"
            value={roles[m.id] ?? "none"}
            onChange={(e) => setRoles({ ...roles, [m.id]: e.target.value })}
          >
            <option value="none">不加入</option>
            <option value="member">成员</option>
            <option value="manager">空间管理员</option>
          </select>
        </label>
      ))}
      <small>未入选成员将失去访问权。转为私密后不能直接转回开放。</small>
      {!!excluded.length && (
        <p className="vc-note">
          以下贡献者将失去访问权：{excluded.map((m) => m.realName).join("、")}
        </p>
      )}
      {!managerIds.length && <small>请至少选择一名空间管理员。</small>}
      <button
        type="button"
        disabled={!managerIds.length}
        className="vc-primary"
        onClick={() =>
          send({ type: "visibility", spaceId: v.id, visibility: "private", memberIds, managerIds })
        }
      >
        确认转为私密
      </button>
    </div>
  );
}
