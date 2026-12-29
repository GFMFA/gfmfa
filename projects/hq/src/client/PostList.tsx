import { lazy, Suspense, useState } from "react";
import type { DriveItem } from "../records.ts";
import { useLoad } from "./api.ts";
import { Dialog, ErrorText, Loading } from "./Controls.tsx";
import type { Summary } from "./scope.ts";

const Composer = lazy(() => import("./Composer.tsx"));

export function NewPost({ space, me, item }: { space: Summary; me: string; item?: DriveItem }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      {!space.archived && (
        <button
          type="button"
          className={item ? "link" : "primary end"}
          onClick={() => setOpen(true)}
        >
          {item ? "分享到帖子" : "发新帖"}
        </button>
      )}
      {open && (
        <Dialog title="发新帖" close={close}>
          <Suspense>
            <Composer
              shared={item}
              space={space}
              me={me}
              close={close}
              sent={(post) => location.assign(`?post=${post}`)}
            />
          </Suspense>
        </Dialog>
      )}
    </>
  );
}

export function stamp(time: number) {
  const date = new Date(time);
  const now = new Date();
  const hours = [date.getHours(), date.getMinutes()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  if (date.toDateString() === now.toDateString()) return `今天 ${hours}`;
  now.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return `昨天 ${hours}`;
  return (
    (now.getFullYear() === date.getFullYear() ? "" : `${date.getFullYear()} 年 `) +
    (date.getMonth() + 1) +
    " 月 " +
    date.getDate() +
    " 日"
  );
}

export function PostList({ space, order }: { space: Summary; order: "activity" | "created" }) {
  const list = useLoad("posts", { space: space.id, order });
  return (
    <>
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error} retry={list.reload} />
      {list.data?.map((item) => (
        <a className="post-link row" key={item.id} href={`?post=${item.id}`}>
          {!!item.pinned && <span className="pin">置顶</span>}
          <strong className="grow">{item.title || item.summary || "无标题"}</strong>
          {!!item.locked && <small>已锁定</small>}
          <small className="time">
            {stamp(item.created)} · {item.replies} 条回复
          </small>
        </a>
      ))}
      {list.data?.length === 0 && (
        <p className="empty">
          {space.archived ? "此空间没有帖子。" : "还没有帖子。发新帖，和大家分享近况。"}
        </p>
      )}
    </>
  );
}
