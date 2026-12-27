import { Ellipsis } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { displayMemberName } from "../../store.ts";
import type {
  Action,
  Entry,
  Post,
  PrototypeController,
  Snapshot,
  Space,
  State,
} from "../../types.ts";

export type Room = Snapshot<Space>;
export type Thread = Snapshot<Post>;
export type Row = Snapshot<Entry>;
type Page = "空间" | "全部空间" | "动态" | "成员" | "我的";
export type Route = {
  page?: Page;
  space?: string;
  post?: string;
  folder?: string | null;
  drive?: boolean;
  entry?: string;
};
export type Panel = {
  title: string;
  content: ReactNode;
  kind?: "spaces" | "tree" | "preview" | "menu" | "lightbox";
  anchor?: DOMRect;
};
type Studio = PrototypeController & {
  room: Room;
  go: (route: Route) => void;
  open: (panel: Panel) => void;
  close: () => void;
  send: (action: Action) => void;
};
export const Context = createContext<Studio | null>(null);
export function useStudio() {
  const value = useContext(Context);
  if (!value) throw new Error("Missing studio");
  return value;
}
export function name(s: State, id: string) {
  const person = s.members.find((m) => m.id === id);
  return person ? displayMemberName(person) : "此内容不可用";
}
export function date(at: string) {
  return at.slice(5, 10);
}

export function opening(p: Thread, s: State) {
  return excerpt(p.entries[0], s);
}
export function excerpt(entry: Row, s: State) {
  const block = entry?.blocks[0];
  if (!block) return "此内容不可用";
  if (block.kind === "attachment") return block.fileName;
  if (block.kind === "reference") return "网盘引用";
  return (
    block.segments
      .map((t) =>
        typeof t === "string"
          ? t
          : t.kind === "mention"
            ? "@" + name(s, t.memberId)
            : t.kind === "link"
              ? t.label
              : "引用",
      )
      .join("")
      .replace(/^#+\s*/, "")
      .replace(/\n(?:> |\| |- ).*$/s, "")
      .replace(/\s+/g, " ")
      .trim() ||
    block.checklist?.[0]?.text ||
    "清单"
  );
}
export function headline(p: Thread, s: State) {
  return p.title || opening(p, s);
}
export function Avatar({ id }: { id: string }) {
  const { state } = useStudio();
  const tone = Array.from(id).reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 0) % 6;
  return (
    <span aria-hidden="true" className="vc-avatar" data-tone={tone}>
      {id ? name(state, id).slice(0, 1) : "–"}
    </span>
  );
}
export function More({ children }: { children: ReactNode }) {
  const { open } = useStudio();
  return (
    <button
      type="button"
      aria-label="更多操作"
      className="vc-more"
      onClick={(e) =>
        open({
          title: "更多操作",
          kind: "menu",
          anchor: e.currentTarget.getBoundingClientRect(),
          content: <div className="vc-stack">{children}</div>,
        })
      }
    >
      <Ellipsis />
    </button>
  );
}
export function Author({ id }: { id: string }) {
  const { state: s, open } = useStudio();
  const m = s.members.find((m) => m.id === id);
  if (!m) return <small>此内容不可用</small>;
  return (
    <button
      type="button"
      className="vc-author"
      onClick={(event) =>
        open({
          kind: "menu",
          anchor: event.currentTarget.getBoundingClientRect(),
          title: displayMemberName(m),
          content: (
            <div className="vc-stack">
              <small>真实姓名：{m.realName}</small>
              <p>{m.bio}</p>
              {m.status === "deactivated" && <strong>已停用</strong>}
            </div>
          ),
        })
      }
    >
      {displayMemberName(m)}
    </button>
  );
}
