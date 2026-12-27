import { useState } from "react";
import { by, useDesk } from "./desk.ts";

export function Avatar({ id }: { id: string }) {
  const { s } = useDesk();
  const tone = s.members.findIndex((m) => m.id === id) % 5;
  return (
    <span aria-hidden="true" className="vb-avatar" data-tone={tone}>
      {by(s, id).slice(-1)}
    </span>
  );
}
export function Author({ id, mention = false }: { id: string; mention?: boolean }) {
  const { s, show } = useDesk();
  return id ? (
    <button className="vb-author" type="button" onClick={() => show({ kind: "资料", id })}>
      {mention ? "@" : <Avatar id={id} />}
      {by(s, id)}
    </button>
  ) : null;
}
export function Confirm({ label, run }: { label: string; run: () => void }) {
  const [armed, set] = useState(false);
  return armed ? (
    <span className="vb-actions">
      <button
        type="button"
        onClick={() => {
          set(false);
          run();
        }}
      >
        确认{label}
      </button>
      <button type="button" onClick={() => set(false)}>
        取消
      </button>
    </span>
  ) : (
    <button type="button" onClick={() => set(true)}>
      {label}
    </button>
  );
}
