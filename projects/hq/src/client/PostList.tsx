import { memo, useEffect, useRef, useState } from "react";
import type { Calls } from "../http.ts";
import type { DriveItem } from "../records.ts";
import { useLoad } from "./api.ts";
import { Dialog, ErrorText, Loading } from "./Controls.tsx";
import { Thumb } from "./media.tsx";
import { onDemand, Page } from "./Page.tsx";
import { Avatar, historicalName } from "./Profiles.tsx";
import { navigate } from "./router.ts";
import { useReturnScroll } from "./session.ts";
import { glideHandlers, type Summary, spacePath, stamp } from "./ui.tsx";

const writing = onDemand(() => import("./Composer.tsx"), "editor", "编辑器");
export function Composer(props: Parameters<typeof import("./Composer.tsx").default>[0]) {
  return <Page source={writing} params={props} />;
}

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
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  return (
    <Dialog title="发新帖" close={close}>
      <Composer
        shared={item}
        space={space}
        me={me}
        close={close}
        sent={(post) => {
          if (!alive.current) return;
          close();
          navigate(`${spacePath(space.id)}?post=${post}`, { transition: "drill-in" });
        }}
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
  const author = "author" in post ? post.author : null;
  const authorActive = "authorActive" in post ? !!post.authorActive : false;
  const authorAvatar = "authorAvatar" in post ? (post.authorAvatar ?? undefined) : undefined;
  const name = author ? historicalName(author, authorActive) : context;
  return (
    <a className="post-link row-hit" href={`${href}?post=${post.id}`}>
      <span className="grow">
        <span className="subject">
          {"pinned" in post && !!post.pinned && <span className="pin">置顶</span>}
          {post.title ? <strong>{post.title}</strong> : post.summary || "无标题"}
        </span>
        <small className="post-info">
          {name && (
            <span className="post-author">
              {author && authorActive && (
                <span aria-hidden="true">
                  <Avatar id={authorAvatar} name={author} />
                </span>
              )}
              <span>{name}</span>
            </span>
          )}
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

type Rows = { posts: Calls["posts"]["output"]; active: boolean; day: string; zone: string };

// Refreshes still check access. Compare the full JSON projection, including
// author and photo changes, and invalidate relative dates on local clock changes.
const PostRows = memo(
  function PostRows({ posts, active }: Rows) {
    return (
      <div className="post-list glide-y" {...glideHandlers("a.post-link")}>
        {posts.map((post) => (
          <PostLink key={post.id} post={post} active={active} />
        ))}
      </div>
    );
  },
  (a, b) =>
    a.active === b.active &&
    a.day === b.day &&
    a.zone === b.zone &&
    (a.posts === b.posts || JSON.stringify(a.posts) === JSON.stringify(b.posts)),
);

export function PostList({ space, order }: { space: Summary; order: "activity" | "created" }) {
  const list = useLoad("posts", { space: space.id, order });
  useReturnScroll(!!list.data);
  return (
    <>
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error} retry={list.reload} />
      {list.data && list.data.length > 0 && (
        <PostRows
          posts={list.data}
          active={list.applied?.order === "activity"}
          day={new Date().toDateString()}
          zone={Intl.DateTimeFormat().resolvedOptions().timeZone}
        />
      )}
      {list.data?.length === 0 && (
        <p className="empty">{space.archived ? "此空间没有帖子。" : "还没有帖子。"}</p>
      )}
    </>
  );
}
