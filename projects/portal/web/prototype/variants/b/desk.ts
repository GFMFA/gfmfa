import { createContext, useContext, useLayoutEffect, useState } from "react";
import { displayMemberName as name } from "../../store.ts";
import {
  canManageSpace,
  canWriteSpace,
  type DriveFile,
  type DriveFolder,
  type Entry,
  type Post,
  type PrototypeController,
  type ReferenceBlock,
  reference,
  type Snapshot,
  type State,
} from "../../types.ts";

export type Story = Snapshot<Post>;
export type Line = Snapshot<Entry>;
export type Item = Snapshot<DriveFile | DriveFolder>;
type Page = "帖子" | "网盘" | "阅读" | "成员" | "个人" | "管理" | "动态" | "全部空间";
type Route = {
  page: Page;
  spaceId: string;
  postId?: string;
  folderId?: string | null;
  anchor?: string;
};
export type Source = { postId: string; entryId: string; blockId: string };
export type Panel =
  | "切换空间"
  | "上传文件"
  | "新建文件夹"
  | "邀请成员"
  | "新建空间"
  | { kind: "资料"; id: string }
  | { kind: "查看"; ref: ReferenceBlock }
  | { kind: "附件"; source: Source }
  | { kind: "撰写"; edit?: string; reply?: string; share?: ReferenceBlock }
  | null;
export type Props = { ctrl: PrototypeController };
export const date = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};
export const person = (s: State, id: string) => s.members.find((m) => m.id === id);
export function by(s: State, id: string) {
  const m = person(s, id);
  return m ? name(m) : "此内容不可用";
}
export function headline(p: Story, s: State) {
  const b = p.entries[0]?.blocks[0];
  if (p.title) return p.title;
  if (b?.kind === "attachment") return b.fileName;
  if (b?.kind === "reference") return "网盘引用";
  return (
    b?.segments
      .map((t) =>
        typeof t === "string"
          ? t
          : t.kind === "mention"
            ? `@${by(s, t.memberId)}`
            : t.kind === "link"
              ? t.label
              : "引用",
      )
      .join("")
      .split("\n")[0]
      .replace(/^#+ /, "")
      .slice(0, 90) || "此内容不可用"
  );
}
export function asRef(item: Item) {
  return reference("parentId" in item ? "folder" : "file", item.id);
}
export function usePaper(ctrl: PrototypeController) {
  const { state: s, dispatch } = ctrl;
  const home = s.spaces.find((v) => v.isCommons) ?? s.spaces[0];
  const [route, setRoute] = useState<Route>({ page: "帖子", spaceId: home.id });
  const [panel, show] = useState<Panel>(null);
  const space = s.spaces.find((v) => v.id === route.spaceId) ?? home;
  const post = s.posts.find(
    (p) => p.spaceId === space.id && p.id === route.postId && p.status === "live",
  );
  const page = route.page === "阅读" && !post ? "帖子" : route.page;
  const folderId =
    s.folders.find((f) => f.spaceId === space.id && f.id === route.folderId && f.status === "live")
      ?.id ?? null;
  const manager = canManageSpace(space.id, s);
  const writable = canWriteSpace(space.id, s);
  function go(page: Page, spaceId = space.id, extra: Partial<Route> = {}) {
    show(null);
    setRoute({ page, spaceId, ...extra });
  }
  function read(p: Story, anchor?: string) {
    go("阅读", p.spaceId, { postId: p.id, anchor });
  }
  useLayoutEffect(() => {
    if (route.anchor) document.getElementById(route.anchor)?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [route]);
  useLayoutEffect(() => {
    if (space.id !== route.spaceId || s.toast === "已重置。") {
      show(null);
      setRoute({ page: "帖子", spaceId: home.id });
    }
  }, [space.id, route.spaceId, s.toast, home.id]);
  return {
    ctrl,
    s,
    dispatch,
    space,
    post,
    page,
    folderId,
    manager,
    writable,
    panel,
    show,
    go,
    read,
  };
}
export const Paper = createContext<ReturnType<typeof usePaper> | null>(null);
export function useDesk() {
  const d = useContext(Paper);
  if (!d) throw Error("Missing paper");
  return d;
}
