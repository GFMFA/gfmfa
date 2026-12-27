import { createContext, useContext } from "react";
import type { AssetKey } from "../../assets.ts";
import { displayMemberName as nameOf } from "../../store.ts";
import type {
  Action,
  DriveFile,
  DriveFolder,
  Entry,
  Post,
  PrototypeController,
  Snapshot,
  Space,
  State,
} from "../../types.ts";

export type Item = Snapshot<DriveFile | DriveFolder>;
export type Thread = Snapshot<Post>;
export type Row = Snapshot<Entry>;
export type Room = Snapshot<Space>;

export type Media = { assetKey?: AssetKey; mimeType: string; sizeBytes: number };

export type Tab = "帖子" | "网盘" | "管理";
export type Page = "动态" | "成员" | "个人" | "全部空间";
export type Panel =
  | {
      kind: "切换空间" | "邀请链接" | "管理" | "上传文件" | "新建文件夹";
    }
  | { kind: "成员资料"; id: string }
  | { kind: "文件详情"; id: string }
  | { kind: "预览"; file: Media; name: string }
  | { kind: "复制到网盘"; postId: string; entryId: string; blockId: string }
  | { kind: "发新帖" | "回复" | "编辑"; entryId?: string; share?: string }
  | { kind: "回应"; entryId: string }
  | { kind: "帖子设置" }
  | { kind: "确认永久清除"; action: Action };
export type Route = {
  page?: Page;
  spaceId: string;
  tab: Tab;
  folderId?: string | null;
  postId?: string;
  anchor?: string;
};
type UI = PrototypeController & {
  space: Room;
  manager: boolean;
  open: (panel: Panel | null) => void;
  go: (route: Route) => void;
  showPage: (page: Page) => void;
  finish: (action: Action) => void;
};
export const Context = createContext<UI | null>(null);
export function useUI() {
  const ui = useContext(Context);
  if (!ui) throw Error("Missing workspace");
  return ui;
}
export function date(value: string) {
  return value.slice(5, 10);
}
export function fullName(m: State["members"][number]) {
  return nameOf(m) === m.realName ? m.realName : nameOf(m) + "（" + m.realName + "）";
}
export function heading(p: Thread) {
  const first = p.entries[0]?.blocks[0];
  if (p.title) return p.title;
  if (first?.kind === "attachment") return first.fileName;
  if (first?.kind === "reference") return "网盘引用";
  return (
    first?.segments
      .filter((t) => typeof t === "string")
      .join("")
      .trim()
      .slice(0, 90) || (first ? "查看帖子" : "此内容不可用")
  );
}

export function keyed<T>(items: T[], identity: (value: T) => string = JSON.stringify) {
  const counts = new Map<string, number>();
  return items.map((value) => {
    const key = identity(value);
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    return { value, key: key + ":" + n };
  });
}
