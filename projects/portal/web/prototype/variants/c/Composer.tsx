import { X } from "lucide-react";
import { useState } from "react";
import { type AssetKey, assets } from "../../assets.ts";
import { displayMemberName } from "../../store.ts";
import { type Block, type InlineToken, reference, type Snapshot } from "../../types.ts";
import { keys } from "./Media.tsx";
import { name, type Row, type Thread, useStudio } from "./studio.tsx";

export type RefBlock = Extract<Block, { kind: "reference" }>;
function draftToken(value: InlineToken) {
  return { id: crypto.randomUUID(), value };
}
export function Composer({
  post,
  reply,
  edit,
  share,
}: {
  post?: Thread;
  reply?: Row;
  edit?: Row;
  share?: RefBlock;
}) {
  const { state: s, room, send, resolveReference, searchMembers } = useStudio();
  const [title, setTitle] = useState(edit?.seq === 1 ? (post?.title ?? "") : "");
  const initial = edit?.blocks.find((b) => b.kind === "prose");
  const [tokens, setTokens] = useState(() => (initial?.segments ?? [""]).map(draftToken));
  const [blocks, setBlocks] = useState<Snapshot<Block>[]>(
    () => edit?.blocks.filter((b) => b !== initial) ?? (share ? [share] : []),
  );
  const [remove, setRemove] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [tasks, setTasks] = useState(initial?.checklist?.map((i) => i.text).join("\n") ?? "");
  const [check, setCheck] = useState(!!initial?.checklist);
  const [url, setUrl] = useState("");
  const [link, setLink] = useState(false);
  const [label, setLabel] = useState("");
  const [picker, setPicker] = useState(false);
  const [target, setTarget] = useState(room.id);
  const [cursor, setCursor] = useState({
    index: 0,
    pos: typeof tokens[0].value === "string" ? tokens[0].value.length : 0,
  });
  const stalled =
    s.uploadStall &&
    blocks.some((b) => b.kind === "attachment" && !edit?.blocks.some((old) => old.id === b.id));
  const invalid = blocks.some((b) => b.kind === "reference" && !resolveReference(b));
  const hasText =
    tokens.some(({ value: t }) => (typeof t === "string" ? t.trim() : true)) || tasks.trim();
  function insert(t: InlineToken) {
    const next = [...tokens];
    const current = next[cursor.index];
    const text = current?.value;
    if (typeof text === "string") {
      next.splice(
        cursor.index,
        1,
        { ...current, value: text.slice(0, cursor.pos) },
        draftToken(t),
        draftToken(text.slice(cursor.pos)),
      );
      setCursor({ index: cursor.index + 2, pos: 0 });
    } else {
      next.push(draftToken(t), draftToken(""));
      setCursor({ index: next.length - 1, pos: 0 });
    }
    setTokens(next);
    setQuery(null);
    setLink(false);
  }
  function publish() {
    const output: Block[] = structuredClone(blocks) as Block[];
    if (hasText)
      output.unshift({
        kind: "prose",
        id: initial?.id ?? crypto.randomUUID(),
        segments: tokens.map(({ value }) => value),
        checklist: tasks
          .split("\n")
          .filter((t) => t.trim())
          .map((text) => ({
            text,
            id: crypto.randomUUID(),
            checked: initial?.checklist?.some((i) => i.text === text && i.checked) ?? false,
          })),
      });
    if (edit && post)
      send({
        type: "edit",
        entryId: edit.id,
        postId: post.id,
        title: title || null,
        blocks: output,
      });
    else if (post)
      send({ type: "reply", postId: post.id, replyToEntryId: reply?.id, blocks: output });
    else send({ type: "create-post", spaceId: room.id, title: title || null, blocks: output });
  }
  return (
    <div className="vc-stack">
      {(!post || edit?.seq === 1) && (
        <input
          placeholder="标题（选填）"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {tokens.map(({ id, value: t }, i) =>
        typeof t === "string" ? (
          <textarea
            key={id}
            rows={i === 0 ? 5 : 2}
            placeholder="撰写正文，支持 Markdown"
            value={t}
            onSelect={(e) => setCursor({ index: i, pos: e.currentTarget.selectionStart })}
            onChange={(e) => {
              const value = e.target.value;
              setTokens(tokens.map((old, j) => (i === j ? { ...old, value } : old)));
              setCursor({ index: i, pos: e.target.selectionStart });
            }}
          />
        ) : (
          <button
            type="button"
            key={id}
            onClick={() => {
              setTokens(tokens.filter((_, j) => j !== i));
              setCursor({ index: 0, pos: 0 });
            }}
          >
            {t.kind === "mention"
              ? "@" + name(s, t.memberId)
              : t.kind === "link"
                ? t.label
                : "#" + post?.entries.find((e) => e.id === t.entryId)?.seq}
            <X />
          </button>
        ),
      )}
      <div className="vc-wrap">
        <button type="button" onClick={() => setQuery(query === null ? "" : null)}>
          @ 提及
        </button>
        <button type="button" onClick={() => setLink(!link)}>
          链接
        </button>
        <button type="button" onClick={() => setCheck(!check)}>
          清单
        </button>
        <button type="button" onClick={() => setPicker(!picker)}>
          引用网盘
        </button>
      </div>
      {query !== null && (
        <>
          <input placeholder="搜索成员" value={query} onChange={(e) => setQuery(e.target.value)} />
          {searchMembers(query).map((m) => (
            <button
              type="button"
              key={m.id}
              onClick={() => insert({ kind: "mention", memberId: m.id })}
            >
              {displayMemberName(m)} · {m.realName}
            </button>
          ))}
        </>
      )}
      {link && (
        <>
          <input placeholder="链接文字" value={label} onChange={(e) => setLabel(e.target.value)} />
          <input
            placeholder="https://"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button
            type="button"
            disabled={!/^https?:\/\//i.test(url) || !URL.canParse(url)}
            onClick={() => insert({ kind: "link", href: url, label: label || url })}
          >
            插入链接
          </button>
        </>
      )}
      {check && (
        <textarea value={tasks} onChange={(e) => setTasks(e.target.value)} placeholder="每行一项" />
      )}
      {post && (
        <select
          aria-label="引用楼层"
          value=""
          onChange={(e) => insert({ kind: "entry_ref", entryId: e.target.value })}
        >
          <option disabled value="">
            引用楼层
          </option>
          {post.entries
            .filter((e) => e.status === "live")
            .map((e) => (
              <option value={e.id} key={e.id}>
                #{e.seq} · {name(s, e.authorId)}
              </option>
            ))}
        </select>
      )}
      <select
        aria-label="添加附件"
        value=""
        onChange={(e) => {
          const assetKey = e.target.value as AssetKey;
          const { fileName, mimeType, sizeBytes } = assets[assetKey];
          setBlocks([
            ...blocks,
            {
              kind: "attachment",
              id: crypto.randomUUID(),
              assetKey,
              fileName,
              mimeType,
              sizeBytes,
            },
          ]);
        }}
      >
        <option disabled value="">
          添加附件
        </option>
        {keys.map((k) => (
          <option key={k} value={k}>
            {assets[k].fileName}
          </option>
        ))}
      </select>
      {picker && (
        <>
          <select aria-label="引用来源" value={target} onChange={(e) => setTarget(e.target.value)}>
            {s.spaces.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          {[...s.folders, ...s.files]
            .filter((f) => f.spaceId === target && f.status === "live")
            .map((f) => (
              <button
                type="button"
                key={f.id}
                onClick={() => {
                  setBlocks([
                    ...blocks,
                    {
                      ...reference("parentId" in f ? "folder" : "file", f.id),
                      id: crypto.randomUUID(),
                    },
                  ]);
                  setPicker(false);
                }}
              >
                {f.name}
              </button>
            ))}
        </>
      )}
      {blocks.map((b) => (
        <div className="vc-line" key={b.id}>
          <span className="vc-grow">
            {b.kind === "reference"
              ? (resolveReference(b)?.name ?? "此内容不可用")
              : b.kind === "attachment"
                ? b.fileName
                : "正文"}
          </span>
          {remove === b.id ? (
            <>
              <button type="button" onClick={() => setRemove("")}>
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setBlocks(blocks.filter((x) => x.id !== b.id));
                  setRemove("");
                }}
              >
                确认移除
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setRemove(b.id)}>
              移除
            </button>
          )}
        </div>
      ))}
      {stalled && <small>上传已暂停，请恢复上传或移除附件。</small>}
      {invalid && <small>请先移除不可用的引用。</small>}
      <button
        type="button"
        className="vc-primary"
        disabled={!!remove || invalid || stalled || (!hasText && !blocks.length)}
        onClick={publish}
      >
        {edit ? "保存" : "发布"}
      </button>
    </div>
  );
}
