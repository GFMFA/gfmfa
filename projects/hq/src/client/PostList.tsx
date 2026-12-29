import { useState } from "react";
import type { Calls } from "../http.ts";
import type { DriveItem } from "../records.ts";
import { useLoad } from "./api.ts";
import { Dialog, ErrorText, Loading } from "./Controls.tsx";
import { Composer } from "./Page.tsx";
import { historicalName } from "./Profiles.tsx";
import { type Summary, spacePath } from "./scope.ts";
import { useReturnScroll } from "./session.ts";
import { Thumb } from "./Viewer.tsx";

export function NewPostDialog({
  space,
  me,
  item,
  close,
}: {
  space: Summary;
  me: string;
  item?: DriveItem;
  close: () => void;
}) {
  return (
    <Dialog title="发新帖" close={close}>
      <Composer
        shared={item}
        space={space}
        me={me}
        close={close}
        sent={(post) => location.assign(`?post=${post}`)}
      />
    </Dialog>
  );
}

export function NewPost({ space, me }: { space: Summary; me: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {!space.archived && (
        <button type="button" className="primary end" onClick={() => setOpen(true)}>
          发新帖
        </button>
      )}
      {open && <NewPostDialog space={space} me={me} close={() => setOpen(false)} />}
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
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hours}`;
  return (
    (now.getFullYear() === date.getFullYear() ? "" : `${date.getFullYear()} 年 `) +
    (date.getMonth() + 1) +
    " 月 " +
    date.getDate() +
    " 日"
  );
}

type Listed = Calls["posts"]["output"][number] | Calls["myPosts"]["output"][number];

export function PostLink({
  post,
  context,
  active,
}: {
  post: Listed;
  context?: string;
  active?: boolean;
}) {
  const last = active && "lastReply" in post ? post.lastReply : null;
  const at = last ?? post.created;
  const href = "space" in post ? spacePath(post.space) : "";
  const name =
    "author" in post ? post.author && historicalName(post.author, !!post.authorActive) : context;
  return (
    <a className="post-link row-hit" href={`${href}?post=${post.id}`}>
      <span className="grow">
        <span className="subject">
          {"pinned" in post && !!post.pinned && <span className="pin">置顶</span>}
          {post.title ? <strong>{post.title}</strong> : post.summary || "无标题"}
        </span>
        <small className="post-info">
          {name && <span>{name}</span>}
          {"replies" in post && post.replies > 0 && <span>{post.replies} 条回复</span>}
          <span>
            {last !== null && "最后回复 "}
            <time className="time" dateTime={new Date(at).toISOString()}>
              {stamp(at)}
            </time>
          </span>
          {"locked" in post && !!post.locked && <span>已锁定</span>}
        </small>
      </span>
      {post.photo && (
        <span className="post-photo" aria-hidden="true">
          <Thumb asset={post.photo} />
        </span>
      )}
    </a>
  );
}

export function PostList({ space, order }: { space: Summary; order: "activity" | "created" }) {
  const list = useLoad("posts", { space: space.id, order });
  useReturnScroll(!!list.data);
  return (
    <>
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error} retry={list.reload} />
      {list.data?.map((post) => (
        <PostLink key={post.id} post={post} active={list.applied?.order === "activity"} />
      ))}
      {list.data?.length === 0 && (
        <p className="empty">
          {space.archived ? "此空间没有帖子。" : "还没有帖子。发新帖，和大家分享近况。"}
        </p>
      )}
    </>
  );
}
