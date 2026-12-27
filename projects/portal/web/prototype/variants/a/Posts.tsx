import {
  Ban,
  Check,
  ChevronRight,
  FileText,
  Folder,
  Hash,
  ImageIcon,
  LayoutGrid,
  LockKeyhole,
  Pin,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import Markdown from "react-markdown";
import { displayMemberName as nameOf } from "../../store.ts";
import {
  buildOrderedEntries,
  type EntryOrderMode,
  type InlineToken,
  type ReactionSymbol,
  type Snapshot,
  type State,
} from "../../types.ts";
import { preview, Save } from "./Drive.tsx";
import { Avatar, Person } from "./Identity.tsx";
import { date, heading, keyed, type Room, type Row, type Thread, useUI } from "./workspace.ts";

function excerpt(p: Thread, s: State) {
  const prose = p.entries[0].blocks.find((b) => b.kind === "prose");
  return prose?.segments
    .map((t) => {
      if (typeof t === "string") return t;
      if (t.kind === "link") return t.label;
      if (t.kind === "entry_ref") {
        const row = p.entries.find((e) => e.id === t.entryId && e.status === "live");
        return row ? "#" + row.seq : "此内容不可用";
      }
      const m = s.members.find((m) => m.id === t.memberId);
      return m ? "@" + nameOf(m) : "此内容不可用";
    })
    .join("")
    .replace(/^#{1,6} .*\n+/, "")
    .split(/\n\s*\n/)[0]
    .replace(/^>\s*/, "")
    .trim();
}
export function Posts({ posts }: { posts: readonly Thread[] }) {
  const { go, state, space, open } = useUI();
  if (!posts.length)
    return (
      <div className="va-empty">
        暂无帖子
        {!space.archived && (
          <button type="button" onClick={() => open({ kind: "发新帖" })}>
            发新帖
          </button>
        )}
      </div>
    );
  return (
    <div className="va-feed">
      {[...posts]
        .sort(
          (a, b) =>
            (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) ||
            b.entries[0].createdAt.localeCompare(a.entries[0].createdAt),
        )
        .map((p) => {
          const first = p.entries[0];
          const replies = p.entries.filter((e) => e.status === "live" && e.seq > 1).length;
          const blocks = p.entries.flatMap((e) => e.blocks);
          const images = blocks.flatMap((b) => {
            const data = b.kind === "attachment" && preview(b);
            return data && "url" in data ? [data] : [];
          });
          const refs = first.blocks.filter((b) => b.kind === "reference").length;
          const attachments = first.blocks.filter((b) => b.kind === "attachment").length;
          const text = excerpt(p, state);
          const read = () => go({ spaceId: p.spaceId, tab: "帖子", postId: p.id });
          return (
            <article key={p.id} className="va-post" data-pinned={p.pinnedAt != null}>
              <Avatar id={first.authorId} />
              <div className="va-byline">
                {first.status === "live" && (
                  <>
                    <Person id={first.authorId} />
                    <span>{date(first.createdAt)}</span>
                  </>
                )}
                {p.pinnedAt != null && <Pin aria-label="已置顶" />}
                {p.locked && <span className="va-tag">已锁定</span>}
              </div>
              <div className="va-summary">
                <button type="button" className="va-title" onClick={read}>
                  {p.title || text || heading(p)}
                </button>
                {p.title && text && <div className="va-excerpt">{text}</div>}
              </div>
              {images[0] && <img className="va-thumb" alt="" src={images[0].url} />}
              <div className="va-meta">
                <span>{replies} 条回复</span>
                {images.length > 0 ? (
                  <span>{images.length} 张图片</span>
                ) : (
                  attachments > 0 && <span>{attachments} 个附件</span>
                )}
                {refs > 0 && <span>{refs} 项引用</span>}
              </div>
            </article>
          );
        })}
    </div>
  );
}
export function Spaces({ all }: { all: boolean }) {
  const { state: s, go, space, showPage, dispatch } = useUI();
  function row(v: Room) {
    return (
      <div key={v.id} className="va-line">
        <button
          type="button"
          className="va-choice"
          aria-current={space.id === v.id}
          onClick={() => go({ spaceId: v.id, tab: "帖子" })}
        >
          {v.visibility === "private" ? <LockKeyhole /> : <Hash />}
          {v.name}
          {all && v.id === space.id && <Check className="va-end" />}
        </button>
        {all && !v.isCommons && !v.archived && v.visibility === "open" && (
          <button type="button" onClick={() => dispatch({ type: "subscribe", spaceId: v.id })}>
            {v.subscribed ? "取消订阅" : "订阅"}
          </button>
        )}
      </div>
    );
  }
  const active = s.spaces.filter((v) => !v.archived);
  return (
    <div className="va-stack">
      {active.filter((v) => v.isCommons).map(row)}
      {active
        .filter((v) => !v.isCommons && v.visibility === "open" && (all || v.subscribed))
        .map(row)}
      {active.filter((v) => v.visibility === "private").map(row)}
      {all ? (
        <>
          <h2>已归档 · 只读</h2>
          {s.spaces.filter((v) => v.archived).map(row)}
          <form
            className="va-line"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              dispatch({
                type: "create-space",
                name: String(data.get("name")),
                visibility: data.get("visibility") === "private" ? "private" : "open",
              });
              e.currentTarget.reset();
            }}
          >
            <input name="name" placeholder="空间名称" aria-label="空间名称" required />
            <select name="visibility" aria-label="可见性">
              <option value="open">开放</option>
              <option value="private">私密</option>
            </select>
            <button type="submit">新建</button>
          </form>
        </>
      ) : (
        <button className="va-choice va-all" type="button" onClick={() => showPage("全部空间")}>
          <LayoutGrid />
          全部空间
          <ChevronRight className="va-end" />
        </button>
      )}
    </div>
  );
}

export function jump(id: string) {
  document.getElementById(`va-${id}`)?.scrollIntoView({ block: "start" });
}

function Prose({ segments, post }: { segments: Snapshot<InlineToken[]>; post: Thread }) {
  const source = segments
    .map((t, i) => (typeof t === "string" ? t : `[引用](#va-token-${i})`))
    .join("");
  function link(href: string, children: ReactNode) {
    const token = segments[Number(href.match(/^#va-token-(\d+)$/)?.[1])];
    if (token && typeof token !== "string") {
      if (token.kind === "mention") return <Person id={token.memberId} mention />;
      if (token.kind === "entry_ref") {
        const ref = post.entries.find((e) => e.id === token.entryId && e.status === "live");
        return ref ? (
          <button type="button" title="仅跳转，不参与归组或提醒" onClick={() => jump(ref.id)}>
            #{ref.seq}
          </button>
        ) : (
          "此内容不可用"
        );
      }
      href = token.href;
      children = token.label;
    }
    return /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      children
    );
  }
  const cells = (line: string) => line.trim().slice(1, -1).split("|");
  return (
    <>
      {keyed(source.split(/\n{2,}/)).map(({ value: chunk, key }) => {
        const lines = chunk.split("\n");
        if (lines[0].startsWith("|") && /^\|[ :|-]+\|$/.test(lines[1])) {
          return (
            <table key={key}>
              <thead>
                <tr>
                  {keyed(cells(lines[0])).map(({ value: cell, key }) => (
                    <th key={key}>{cell}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {keyed(lines.slice(2)).map(({ value: line, key }) => (
                  <tr key={key}>
                    {keyed(cells(line)).map(({ value: cell, key }) => (
                      <td key={key}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }
        return (
          <Markdown
            key={key}
            skipHtml
            components={{
              p: ({ children }) => <div className="va-paragraph">{children}</div>,
              img: () => null,
              a: ({ href, children }) => link(href ?? "", children),
            }}
          >
            {chunk}
          </Markdown>
        );
      })}
    </>
  );
}

function Content({ post, entry }: { post: Thread; entry: Row }) {
  const { state: s, open, go, dispatch, space, resolveReference } = useUI();
  return (
    <div className="va-prose">
      {entry.blocks.map((b) => {
        if (b.kind === "prose")
          return (
            <section key={b.id}>
              <Prose post={post} segments={b.segments} />
              {b.checklist?.map((i) => (
                <label className="va-line" key={i.id}>
                  <input
                    type="checkbox"
                    checked={i.checked}
                    disabled={post.locked || space.archived || entry.authorId !== s.actorId}
                    onChange={() =>
                      dispatch({ type: "check", postId: post.id, entryId: entry.id, itemId: i.id })
                    }
                  />
                  {i.text}
                </label>
              ))}
            </section>
          );
        if (b.kind === "reference") {
          const item = resolveReference(b);
          return item ? (
            <button
              type="button"
              key={b.id}
              className="va-chip"
              onClick={() => {
                const folder = "parentId" in item;
                go({
                  tab: "网盘",
                  spaceId: item.spaceId,
                  folderId: folder ? item.id : item.folderId,
                });
                if (!folder) open({ kind: "文件详情", id: item.id });
              }}
            >
              {"parentId" in item ? (
                <Folder />
              ) : item.mimeType === "image/png" ? (
                <ImageIcon />
              ) : (
                <FileText />
              )}
              <span>{item.name}</span>
            </button>
          ) : (
            <span key={b.id} className="va-chip va-note">
              <Ban /> 此内容不可用
            </span>
          );
        }
        const data = preview(b);
        const show = () => open({ kind: "预览", file: b, name: b.fileName });
        return (
          <figure className={data && "url" in data ? "va-picture" : "va-document"} key={b.id}>
            {data && "url" in data && (
              <button className="va-image" type="button" onClick={show}>
                <img src={data.url} alt={b.fileName} />
              </button>
            )}
            <figcaption title={b.fileName}>
              {!(data && "url" in data) && <FileText />}
              <span>{b.caption || b.fileName}</span>
            </figcaption>
            <div className="va-actions">
              {data && (
                <button type="button" onClick={show}>
                  预览
                </button>
              )}
              <Save file={b} name={b.fileName} />
              <button
                type="button"
                onClick={() =>
                  open({ kind: "复制到网盘", postId: post.id, entryId: entry.id, blockId: b.id })
                }
              >
                复制到网盘
              </button>
            </div>
          </figure>
        );
      })}
    </div>
  );
}
export const symbols: ReactionSymbol[] = ["👍", "👀", "❤️", "🎉", "🤔"];

export function Reading({ post }: { post: Thread }) {
  const { space, manager, state: s, open, dispatch } = useUI();
  const [mode, set] = useState<EntryOrderMode>("asc");
  const writable = !space.archived && !post.locked;
  return (
    <>
      {post.title && <h1>{post.title}</h1>}
      {post.locked && (
        <p className="va-callout">
          <LockKeyhole />
          帖子已锁定，可阅读和复制附件。
        </p>
      )}
      <div className="va-wrap va-order">
        <div className="va-segment">
          {(["asc", "desc", "smart"] as const).map((m, i) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => set(m)}>
              {["正序", "倒序", "智能归组"][i]}
            </button>
          ))}
        </div>
        <span className="va-note">回应不代表已读回执</span>
      </div>
      {buildOrderedEntries(post, mode).map(({ id, seq, entry: e, anchorId, placeholder }) =>
        e ? (
          <article key={id} className={anchorId ? "va-entry va-child" : "va-entry"} id={"va-" + id}>
            <div className="va-meta">
              <Avatar id={e.authorId} />
              <Person id={e.authorId} />
              <span>
                · #{seq} · {date(e.createdAt)}
                {e.editedAt && " · 已编辑"}
              </span>
              {e.replyToEntryId && (
                <span>回复 #{post.entries.find((r) => r.id === e.replyToEntryId)?.seq}</span>
              )}
            </div>
            <Content post={post} entry={e} />
            <div className="va-wrap va-responses">
              {symbols.map((symbol) => {
                const ids = e.reactions[symbol];
                return (
                  (writable || ids.length > 0) && (
                    <button
                      className="va-reaction"
                      type="button"
                      key={symbol}
                      disabled={!writable}
                      aria-pressed={ids.includes(s.actorId)}
                      onClick={() =>
                        dispatch({ type: "react", postId: post.id, entryId: id, symbol })
                      }
                    >
                      {symbol}
                      {ids.length || ""}
                    </button>
                  )
                );
              })}
              <button type="button" onClick={() => open({ kind: "回应", entryId: id })}>
                查看回应
              </button>
              {writable && (
                <button type="button" onClick={() => open({ kind: "回复", entryId: id })}>
                  回复
                </button>
              )}
              {writable && e.authorId === s.actorId && (
                <button type="button" onClick={() => open({ kind: "编辑", entryId: id })}>
                  编辑
                </button>
              )}
              {!space.archived && (manager || (writable && e.authorId === s.actorId)) && (
                <button
                  type="button"
                  onClick={() => dispatch({ type: "trash", postId: post.id, entryId: id })}
                >
                  移入回收站
                </button>
              )}
            </div>
          </article>
        ) : (
          <p key={id} className="va-callout" id={"va-" + id}>
            {placeholder}
          </p>
        ),
      )}
      {writable && (
        <button type="button" className="va-reply" onClick={() => open({ kind: "回复" })}>
          <span>写一条回复…</span>
          <strong>回复</strong>
        </button>
      )}
    </>
  );
}
