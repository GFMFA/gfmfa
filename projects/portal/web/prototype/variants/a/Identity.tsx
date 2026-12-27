import { displayMemberName as nameOf } from "../../store.ts";
import type { State } from "../../types.ts";
import { fullName, useUI } from "./workspace.ts";

export function initial(member: State["members"][number]) {
  const name = nameOf(member);
  return name === "阿明" ? "明" : name[0];
}
export function Person({ id, mention = false }: { id: string; mention?: boolean }) {
  const { state, open } = useUI();
  const m = state.members.find((m) => m.id === id);
  return m ? (
    <button type="button" className="va-person" onClick={() => open({ kind: "成员资料", id })}>
      {mention ? "@" : ""}
      {nameOf(m)}
    </button>
  ) : (
    <>此内容不可用</>
  );
}

export function Avatar({ id }: { id: string }) {
  const { state, open } = useUI();
  const member = state.members.find((m) => m.id === id);
  if (!member) return null;
  return (
    <button
      type="button"
      className="va-avatar"
      data-member={id}
      aria-label={fullName(member) + "的资料"}
      onClick={() => open({ kind: "成员资料", id })}
    >
      {initial(member)}
    </button>
  );
}
