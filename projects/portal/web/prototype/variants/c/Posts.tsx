import {
  CircleOff,
  FileText,
  Folder,
  Image as ImageIcon,
  LockKeyhole,
  MessageSquare,
  Pin,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import Markdown from "react-markdown";
import {
  buildOrderedEntries,
  canManageSpace,
  canWriteSpace,
  type EntryOrderMode,
  type InlineToken,
  type ReactionSymbol,
  type Snapshot,
} from "../../types.ts";
import { Composer, type RefBlock } from "./Composer.tsx";
import { Attachment, asset, Preview } from "./Media.tsx";
import {
  Author,
  Avatar,
  date,
  headline,
  More,
  opening,
  type Thread,
  useStudio,
} from "./studio.tsx";

export function Posts({ posts, mine = false }: { posts: Thread[]; mine?: boolean }) {
  const { state: s, room, go, open } = useStudio();
  const live = posts
    .filter((p) => p.status === "live")
    .sort(
      (a, b) =>
        (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) ||
        b.entries[0].createdAt.localeCompare(a.entries[0].createdAt),
    );
  if (!live.length)
    return (
      <div className="vc-empty">
        暂无帖子
        {!mine && !room.archived && (
          <button type="button" onClick={() => open({ title: "发新帖", content: <Composer /> })}>
            发布第一篇帖子
          </button>
        )}
      </div>
    );
  function renderPost(p: Thread) {
    const first = p.entries[0];
    const count = p.entries.filter((e) => e.seq > 1 && e.status === "live").length;
    const image = p.entries
      .filter((e) => e.status === "live")
      .flatMap((e) => e.blocks)
      .find((b) => b.kind === "attachment" && b.mimeType === "image/png");
    const data =
      image?.kind === "attachment" ? asset({ name: image.fileName, ...image }) : undefined;
    const snippet = opening(p, s);
    return (
      <article className="vc-post" key={p.id}>
        <Avatar id={first.authorId} />
        <div className="vc-grow">
          <div className="vc-line">
            {p.pinnedAt != null && <Pin className="vc-pin" aria-label="已置顶" />}
            <button
              type="button"
              className={p.title ? "vc-hit vc-truncate" : "vc-hit vc-untitled"}
              onClick={() => go({ space: p.spaceId, post: p.id })}
            >
              {headline(p, s)}
            </button>
            {p.locked && <small className="vc-locked">已锁定</small>}
          </div>
          {p.title && <div className="vc-snippet">{snippet}</div>}
          <div className="vc-meta">
            <Author id={first.authorId} />
            {first.createdAt && "· " + date(first.createdAt)}
            {count > 0 && (
              <span>
                <MessageSquare />
                {count} 条回复
              </span>
            )}
          </div>
        </div>
        {data && "url" in data && <img className="vc-thumb" src={data.url} alt="" />}
        <PostMenu post={p} />
      </article>
    );
  }
  const pinned = live.filter((p) => p.pinnedAt != null);
  const regular = live.filter((p) => p.pinnedAt == null);
  return (
    <div className="vc-posts">
      {pinned.length > 0 && (
        <section className="vc-post-group" aria-label="置顶帖子">
          {pinned.map(renderPost)}
        </section>
      )}
      {regular.length > 0 && (
        <section className="vc-post-group" aria-label="普通帖子">
          {regular.map(renderPost)}
        </section>
      )}
    </div>
  );
}
export function PostMenu({ post: p }: { post: Thread }) {
  const { state: s, send } = useStudio();
  const manager = canManageSpace(p.spaceId, s);
  if (
    !canWriteSpace(p.spaceId, s) ||
    (!manager && !p.entries.every((e) => e.authorId === s.actorId))
  )
    return null;
  const full =
    p.pinnedAt == null &&
    s.posts.filter((x) => x.spaceId === p.spaceId && x.status === "live" && x.pinnedAt != null)
      .length >= 3;
  const postId = p.id;
  return (
    <More>
      {manager && (
        <>
          <button
            type="button"
            disabled={full}
            onClick={() => send({ type: p.pinnedAt != null ? "unpin" : "pin", postId })}
          >
            {p.pinnedAt != null ? "取消置顶" : full ? "置顶已达 3 篇上限" : "置顶"}
          </button>
          <button
            type="button"
            onClick={() => send({ type: p.locked ? "unlock" : "lock", postId })}
          >
            {p.locked ? "解锁" : "锁定"}
          </button>
        </>
      )}
      <button type="button" onClick={() => send({ type: "trash", postId })}>
        移入回收站
      </button>
    </More>
  );
}
export function jump(id?: string) {
  if (id) document.getElementById("vc-" + id)?.scrollIntoView({ block: "center" });
}
const symbols: ReactionSymbol[] = ["👍", "👀", "❤️", "🎉", "🤔"];
export function Discussion({ post: p }: { post: Thread }) {
  const { state: s, room, dispatch, send, open } = useStudio();
  const [order, setOrder] = useState<EntryOrderMode>("smart");
  const writable = !p.locked && !room.archived;
  const manager = canManageSpace(room.id, s) && !room.archived;
  return (
    <>
      {p.locked && (
        <p className="vc-note">
          <LockKeyhole />
          帖子已锁定，仍可复制附件。
        </p>
      )}
      <div className="vc-order">
        {(["asc", "desc", "smart"] as const).map((mode, i) => (
          <button
            type="button"
            key={mode}
            aria-current={mode === order}
            onClick={() => setOrder(mode)}
          >
            {["正序", "倒序", "智能归组"][i]}
          </button>
        ))}
      </div>
      {buildOrderedEntries(p, order).map((row) => {
        const e = row.entry;
        if (!e)
          return (
            <p className="vc-note" key={row.id} id={"vc-" + row.id}>
              {row.placeholder}
            </p>
          );
        const ids = { postId: p.id, entryId: e.id };
        const own = e.authorId === s.actorId;
        const parent = p.entries.find((other) => other.id === e.replyToEntryId);
        return (
          <article
            className={row.anchorId ? "vc-entry vc-child" : "vc-entry"}
            key={e.id}
            id={"vc-" + e.id}
          >
            <div className="vc-line">
              <Avatar id={e.authorId} />
              <Author id={e.authorId} />
              <small className="vc-grow">
                #{e.seq} · {date(e.createdAt)}
                {e.editedAt && " · 已编辑"}
              </small>
              {parent && (
                <button
                  type="button"
                  onClick={() => jump(parent.id)}
                  disabled={parent.status !== "live" && order !== "smart"}
                >
                  回复 #{parent.seq}
                </button>
              )}
              {(manager || (own && writable)) && (
                <More>
                  {own && writable && (
                    <button
                      type="button"
                      onClick={() =>
                        open({ title: "编辑", content: <Composer post={p} edit={e} /> })
                      }
                    >
                      编辑
                    </button>
                  )}
                  <button type="button" onClick={() => send({ type: "trash", ...ids })}>
                    移入回收站
                  </button>
                </More>
              )}
            </div>
            {e.blocks.map((b) =>
              b.kind === "prose" ? (
                <div key={b.id} className="vc-prose">
                  <Prose tokens={b.segments} post={p} />
                  {b.checklist?.map((i) => (
                    <label key={i.id}>
                      <input
                        type="checkbox"
                        checked={i.checked}
                        disabled={!own || !writable}
                        onChange={() => dispatch({ type: "check", ...ids, itemId: i.id })}
                      />
                      {i.text}
                    </label>
                  ))}
                </div>
              ) : b.kind === "attachment" ? (
                <Attachment key={b.id} block={b} post={p} entry={e} />
              ) : (
                <Reference key={b.id} block={b} />
              ),
            )}
            <div className="vc-reactions">
              {symbols.map((symbol) => (
                <button
                  type="button"
                  key={symbol}
                  disabled={!writable}
                  aria-pressed={e.reactions[symbol].includes(s.actorId)}
                  onClick={() => dispatch({ type: "react", ...ids, symbol })}
                >
                  {symbol}
                  {e.reactions[symbol].length || ""}
                </button>
              ))}
              {writable && (
                <button
                  type="button"
                  onClick={() =>
                    open({ title: "回复 #" + e.seq, content: <Composer post={p} reply={e} /> })
                  }
                >
                  回复
                </button>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}
function Prose({ tokens, post }: { tokens: Snapshot<InlineToken[]>; post: Thread }) {
  const source = tokens
    .map((t, i) => (typeof t === "string" ? t : "[引用](/vc-token/" + i + ")"))
    .join("");
  function safeLink(url: string, label: ReactNode) {
    return /^https?:\/\//i.test(url) ? (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    ) : (
      label
    );
  }
  const occurrences = new Map<string, number>();
  return source.split(/(^(?:\|[^\n]+\|\n)\|[ :|-]+\|(?:\n\|[^\n]+\|)+)/gm).map((part, index) => {
    const occurrence = occurrences.get(part) ?? 0;
    occurrences.set(part, occurrence + 1);
    const key = `${occurrence}:${part}`;
    if (index % 2) {
      const [header, , ...rows] = part.split("\n").map((line) =>
        line
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      );
      return (
        <div className="vc-scroll" key={key}>
          <table>
            <thead>
              <tr>
                {header.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.join("|")}>
                  {row.map((c) => (
                    <td key={c}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return (
      <Markdown
        key={key}
        skipHtml
        components={{
          img: () => null,
          h1: "h3",
          h2: "h3",
          a: ({ href = "", children }) => {
            if (!href.startsWith("/vc-token/")) return safeLink(href, children);
            const t = tokens[Number(href.slice(10))];
            if (!t || typeof t === "string") return children;
            if (t.kind === "link") return safeLink(t.href, t.label);
            if (t.kind === "mention")
              return (
                <span className="vc-mention">
                  @<Author id={t.memberId} />
                </span>
              );
            const target = post.entries.find((e) => e.id === t.entryId);
            return target?.status === "live" ? (
              <button type="button" className="vc-inline" onClick={() => jump(target.id)}>
                #{target.seq}
              </button>
            ) : (
              <small>此内容不可用</small>
            );
          },
        }}
      >
        {part}
      </Markdown>
    );
  });
}
function Reference({ block }: { block: RefBlock }) {
  const { resolveReference, go, open } = useStudio();
  const target = resolveReference(block);
  if (!target)
    return (
      <span className="vc-ref">
        <CircleOff />
        此内容不可用
      </span>
    );
  return (
    <button
      type="button"
      className="vc-ref"
      onClick={() =>
        "parentId" in target
          ? go({ space: target.spaceId, drive: true, folder: target.id })
          : open({ title: target.name, kind: "preview", content: <Preview media={target} /> })
      }
    >
      {"parentId" in target ? (
        <Folder />
      ) : target.mimeType === "image/png" ? (
        <ImageIcon />
      ) : (
        <FileText />
      )}
      <span className="vc-truncate">{target.name}</span>
    </button>
  );
}
