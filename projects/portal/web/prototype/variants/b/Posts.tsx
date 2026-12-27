import { Ellipsis, LockKeyhole, Pin, SmilePlus } from "lucide-react";
import { useState } from "react";
import {
  buildOrderedEntries,
  type EntryOrderMode,
  type ReactionSymbol,
  reactions,
  type State,
} from "../../types.ts";
import { FileBlock, Jump, Prose, photoUrl, Reference } from "./Blocks.tsx";
import { Author, Avatar, Confirm } from "./Common.tsx";
import { by, type Line, type Story, useDesk } from "./desk.ts";

function opening(first: Line, s: State) {
  if (first.status !== "live") return "";
  const prose = first.blocks.find((b) => b.kind === "prose");
  const text = prose?.segments
    .map((t) => {
      if (typeof t === "string") return t;
      if (t.kind === "mention") return `@${by(s, t.memberId)}`;
      return t.kind === "link" ? t.label : "引用";
    })
    .join("")
    .replace(/^#{1,6} .+\n+/, "")
    .split("\n")[0]
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^(?:> |[-*] )|\*\*|\x60/g, "")
    .trim();
  const file = first.blocks.find((b) => b.kind === "attachment");
  return text || prose?.checklist?.[0]?.text || file?.caption || file?.fileName || "网盘引用";
}
export function Posts({ posts }: { posts: Story[] }) {
  const { s, read, page, writable, show } = useDesk();
  const live = posts
    .filter((p) => p.status === "live")
    .sort(
      (a, b) =>
        (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) ||
        b.entries[0].createdAt.localeCompare(a.entries[0].createdAt),
    );
  if (!live.length)
    return (
      <div className="vb-empty">
        暂无帖子
        {writable && page === "帖子" && (
          <button type="button" className="vb-link" onClick={() => show({ kind: "撰写" })}>
            发第一篇帖子
          </button>
        )}
      </div>
    );
  return [true, false].map((pinned) => {
    const group = live.filter((p) => (p.pinnedAt != null) === pinned);
    if (!group.length) return null;
    return (
      <section className="vb-group" key={String(pinned)}>
        <h2>
          {pinned ? (
            <>
              <Pin />
              置顶
            </>
          ) : (
            "最新帖子"
          )}
        </h2>
        {group.map((p) => {
          const first = p.entries[0];
          const entries = p.entries.filter((e) => e.status === "live");
          const blocks = entries.flatMap((e) => e.blocks);
          const cover = blocks
            .map((b) => (b.kind === "attachment" ? photoUrl(b.assetKey) : undefined))
            .find(Boolean);
          const replies = entries.filter((e) => e.seq !== 1).length;
          const refs = blocks.filter((b) => b.kind === "reference").length;
          const total = entries.reduce(
            (n, e) => n + Object.values(e.reactions).reduce((sum, ids) => sum + ids.length, 0),
            0,
          );
          const excerpt = opening(first, s);
          return (
            <article className="vb-story" key={p.id}>
              {first.authorId && (
                <button
                  type="button"
                  className="vb-face"
                  aria-label={by(s, first.authorId)}
                  onClick={() => show({ kind: "资料", id: first.authorId })}
                >
                  <Avatar id={first.authorId} />
                </button>
              )}
              <div className="vb-summary">
                <button type="button" className="vb-title" onClick={() => read(p)}>
                  {p.locked && <LockKeyhole aria-label="已锁定" />}
                  {p.title || excerpt || "此内容不可用"}
                </button>
                {p.title && excerpt && <p className="vb-excerpt">{excerpt}</p>}
                <div className="vb-meta">
                  {first.authorId && <span>{by(s, first.authorId)}</span>}
                  {first.createdAt && (
                    <time dateTime={first.createdAt}> · {first.createdAt.slice(5, 10)}</time>
                  )}
                  {first.authorId && " · "}
                  {replies} 条回复
                  {refs > 0 && <span> · {refs} 项网盘引用</span>}
                  {total > 0 && <span> · {total} 次回应</span>}
                </div>
              </div>
              {cover && <img className="vb-cover" src={cover} alt="" />}
            </article>
          );
        })}
      </section>
    );
  });
}
export function Reader({ post: p }: { post: Story }) {
  const { s, dispatch, manager, writable, go } = useDesk();
  const [order, setOrder] = useState<EntryOrderMode>("asc");
  const postId = p.id;
  return (
    <>
      {p.title && <h1>{p.title}</h1>}
      {p.locked && <p className="vb-note">帖子已锁定，不能回复或修改内容。</p>}
      <div className="vb-between vb-options">
        <div className="vb-segment">
          {(["asc", "desc", "smart"] as const).map((mode, i) => (
            <button
              key={mode}
              type="button"
              aria-pressed={mode === order}
              onClick={() => setOrder(mode)}
            >
              {["正序", "倒序", "智能归组"][i]}
            </button>
          ))}
        </div>
        {writable && (
          <details className="vb-more">
            <summary aria-label="帖子操作">
              <Ellipsis />
            </summary>
            <div className="vb-fly">
              {manager && (
                <>
                  <button
                    type="button"
                    onClick={() => dispatch({ type: p.pinnedAt == null ? "pin" : "unpin", postId })}
                  >
                    {p.pinnedAt == null ? "置顶" : "取消置顶"}
                  </button>
                  <button
                    type="button"
                    onClick={() => dispatch({ type: p.locked ? "unlock" : "lock", postId })}
                  >
                    {p.locked ? "解锁" : "锁定"}
                  </button>
                </>
              )}
              {(manager || p.entries.every((e) => e.authorId === s.actorId)) && (
                <Confirm label="移入回收站" run={() => dispatch({ type: "trash", postId })} />
              )}
              <button type="button" onClick={() => go("管理")}>
                回收站
              </button>
            </div>
          </details>
        )}
      </div>
      {buildOrderedEntries(p, order).map((row) =>
        row.entry ? (
          <EntryView key={row.id} p={p} line={row.entry} grouped={!!row.anchorId} />
        ) : (
          <p className="vb-note" key={row.id}>
            {row.placeholder}
          </p>
        ),
      )}
    </>
  );
}
function EntryView({ p, line: e, grouped }: { p: Story; line: Line; grouped: boolean }) {
  const { s, show, writable, manager, dispatch } = useDesk();
  const open = writable && !p.locked;
  const own = e.authorId === s.actorId;
  const parent = p.entries.find((other) => other.id === e.replyToEntryId);
  const ids = { postId: p.id, entryId: e.id };
  return (
    <article id={e.id} className="vb-entry" data-group={grouped}>
      <div>
        <div className="vb-actions vb-meta">
          <span className="vb-number">#{e.seq} ·</span>
          <Author id={e.authorId} />
          <time dateTime={e.createdAt}>· {e.createdAt.slice(5, 10)}</time>
          {e.editedAt && "已编辑"}
          {parent && <Jump line={parent} />}
        </div>
        {e.blocks.map((b) =>
          b.kind === "prose" ? (
            <div className="vb-prose" key={b.id}>
              <Prose segments={b.segments} post={p} />
              {b.checklist?.map((item) => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    disabled={!open || !own}
                    checked={item.checked}
                    onChange={() => dispatch({ type: "check", ...ids, itemId: item.id })}
                  />
                  {item.text}
                </label>
              ))}
            </div>
          ) : b.kind === "attachment" ? (
            <FileBlock key={b.id} block={b} source={{ ...ids, blockId: b.id }} />
          ) : (
            <Reference key={b.id} target={b} />
          ),
        )}
        <footer className="vb-actions vb-meta">
          <Responses line={e} open={open} postId={p.id} />
          {open && (
            <button type="button" onClick={() => show({ kind: "撰写", reply: e.id })}>
              回复
            </button>
          )}
          {open && own && (
            <button type="button" onClick={() => show({ kind: "撰写", edit: e.id })}>
              编辑
            </button>
          )}
          {writable && (manager || (open && own)) && (
            <Confirm label="删除发言" run={() => dispatch({ type: "trash", ...ids })} />
          )}
        </footer>
      </div>
    </article>
  );
}
function Responses({ line: e, open, postId }: { line: Line; open: boolean; postId: string }) {
  const { s, dispatch } = useDesk();
  const symbols = Object.keys(reactions()) as ReactionSymbol[];
  return (
    <details className="vb-more vb-react">
      <summary aria-label="回应">
        <SmilePlus />
        {symbols
          .filter((k) => e.reactions[k].length)
          .map((k) => (
            <span key={k}>
              {k} {e.reactions[k].length}
            </span>
          ))}
      </summary>
      <div className="vb-fly">
        {symbols.map((symbol) => (
          <div key={symbol} className="vb-actions">
            <button
              type="button"
              disabled={!open}
              aria-pressed={e.reactions[symbol].includes(s.actorId)}
              onClick={() => dispatch({ type: "react", postId, entryId: e.id, symbol })}
            >
              {symbol} {e.reactions[symbol].length}
            </button>
            {e.reactions[symbol].map((id) => (
              <Author key={id} id={id} />
            ))}
          </div>
        ))}
        <p>回应不代表已读回执</p>
      </div>
    </details>
  );
}
