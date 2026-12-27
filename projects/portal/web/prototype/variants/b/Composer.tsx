import { X } from "lucide-react";
import { useState } from "react";
import { type AssetKey, assets } from "../../assets.ts";
import { displayMemberName as name } from "../../store.ts";
import type { Block, InlineToken } from "../../types.ts";
import { keyedParts, keys } from "./Blocks.tsx";
import { Confirm } from "./Common.tsx";
import { asRef, by, type Panel, person, useDesk } from "./desk.ts";

export function Create({ folder }: { folder: boolean }) {
  const { dispatch, space, folderId, show } = useDesk();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const name = String(data.get("name"));
        dispatch(
          folder
            ? { type: "create-folder", name, spaceId: space.id, parentId: folderId }
            : { type: "create-space", name, visibility: data.has("private") ? "private" : "open" },
        );
        show(null);
      }}
    >
      <label>
        名称
        <input required name="name" pattern=".*\S.*" />
      </label>
      {!folder && (
        <label>
          <input type="checkbox" name="private" />
          私密空间
        </label>
      )}
      <button type="submit" className="vb-primary">
        创建
      </button>
    </form>
  );
}

export function Composer({ draft }: { draft: Extract<Panel, { kind: "撰写" }> }) {
  const { s, ctrl, dispatch, space, post, go, show } = useDesk();
  const edit = post?.entries.find((e) => e.id === draft.edit);
  const reply = post?.entries.find((e) => e.id === draft.reply);
  const [title, setTitle] = useState(edit?.seq === 1 ? (post?.title ?? "") : "");
  const [blocks, set] = useState<Block[]>(() =>
    edit ? JSON.parse(JSON.stringify(edit.blocks)) : draft.share ? [draft.share] : [],
  );
  const [q, search] = useState("");
  const [href, link] = useState("");
  const [body, write] = useState("");
  const [task, check] = useState("");
  const [pending, wait] = useState<string[]>([]);
  function addToken(token: Exclude<InlineToken, string>) {
    const tail = blocks.at(-1);
    const text = token.kind === "mention" ? body.replace(/@$/, "") : body;
    const segments = [...(text ? [text] : []), token];
    if (tail?.kind === "prose")
      set([...blocks.slice(0, -1), { ...tail, segments: [...tail.segments, ...segments] }]);
    else set([...blocks, { kind: "prose", id: crypto.randomUUID(), segments }]);
    write("");
  }
  function flush(): Block[] {
    return body.trim()
      ? [...blocks, { kind: "prose", id: crypto.randomUUID(), segments: [body] }]
      : blocks;
  }
  function change(b: Block) {
    set(blocks.map((other) => (other.id === b.id ? b : other)));
  }
  const stalled = s.uploadStall && pending.some((id) => blocks.some((b) => b.id === id));
  const entries = post?.entries.filter((e) => e.status === "live") ?? [];
  const invalid = blocks.some((b) =>
    b.kind === "reference"
      ? !ctrl.resolveReference(b)
      : b.kind === "attachment"
        ? b.uploading || b.uploadError
        : b.segments.some(
            (t) =>
              typeof t !== "string" &&
              (t.kind === "entry_ref"
                ? !entries.some((e) => e.id === t.entryId)
                : t.kind === "mention" && person(s, t.memberId)?.status !== "active"),
          ),
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const content = flush().filter(
          (b) =>
            b.kind !== "prose" ||
            b.checklist?.length ||
            b.segments.some((t) => typeof t !== "string" || t.trim()),
        );
        if (!content.length || invalid || stalled) return;
        if (post) {
          if (edit)
            dispatch({ type: "edit", postId: post.id, entryId: edit.id, title, blocks: content });
          else
            dispatch({
              type: "reply",
              postId: post.id,
              replyToEntryId: reply?.id,
              blocks: content,
            });
          show(null);
        } else {
          dispatch({ type: "create-post", spaceId: space.id, title, blocks: content });
          go("帖子");
        }
      }}
    >
      {(!post || edit?.seq === 1) && (
        <input
          aria-label="标题"
          placeholder="标题（选填）"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {reply && (
        <p>
          回复 {by(s, reply.authorId)} 的 #{reply.seq}
        </p>
      )}
      {blocks.map((b) => (
        <div className="vb-draft" key={b.id}>
          {b.kind === "prose" ? (
            <>
              {keyedParts(b.segments, true).map(({ value: t, key }, i) =>
                typeof t === "string" ? (
                  <textarea
                    key={key}
                    aria-label="编辑正文"
                    value={t}
                    onChange={(e) =>
                      change({
                        ...b,
                        segments: b.segments.map((v, j) => (i === j ? e.target.value : v)),
                      })
                    }
                  />
                ) : (
                  <button
                    key={key}
                    type="button"
                    onClick={() => change({ ...b, segments: b.segments.filter((_, j) => i !== j) })}
                  >
                    {t.kind === "mention"
                      ? `@${by(s, t.memberId)}`
                      : t.kind === "link"
                        ? t.label
                        : "#" +
                          (entries.find((e) => e.id === t.entryId)?.seq ?? "此内容不可用")}{" "}
                    <X />
                  </button>
                ),
              )}
              {b.checklist?.map((c) => (
                <label key={c.id}>
                  <input
                    type="checkbox"
                    checked={c.checked}
                    onChange={() =>
                      change({
                        ...b,
                        checklist: b.checklist?.map((v) =>
                          c.id === v.id ? { ...v, checked: !v.checked } : v,
                        ),
                      })
                    }
                  />
                  {c.text}
                </label>
              ))}
            </>
          ) : b.kind === "reference" ? (
            (ctrl.resolveReference(b)?.name ?? "此内容不可用")
          ) : (
            b.fileName
          )}
          <Confirm
            label={b.kind === "reference" ? "移除引用" : "移除内容"}
            run={() => set(blocks.filter((v) => v.id !== b.id))}
          />
        </div>
      ))}
      <textarea
        aria-label="正文"
        value={body}
        onChange={(e) => write(e.target.value)}
        placeholder="写下正文，支持 Markdown"
      />
      <details open={body.endsWith("@") || undefined}>
        <summary>@ 提及成员</summary>
        <input value={q} onChange={(e) => search(e.target.value)} placeholder="搜索姓名或拼音" />
        {ctrl.searchMembers(q).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => addToken({ kind: "mention", memberId: m.id })}
          >
            {name(m)}（{m.realName}）
          </button>
        ))}
      </details>
      {post && (
        <select
          aria-label="引用发言"
          value=""
          onChange={(e) => addToken({ kind: "entry_ref", entryId: e.target.value })}
        >
          <option disabled value="">
            引用发言
          </option>
          {entries.map((e) => (
            <option key={e.id} value={e.id}>
              #{e.seq} · {by(s, e.authorId)}
            </option>
          ))}
        </select>
      )}
      <details>
        <summary>插入链接或清单</summary>
        <input value={href} onChange={(e) => link(e.target.value)} placeholder="https://" />
        <button
          type="button"
          disabled={!/^https?:\/\//i.test(href) || !URL.canParse(href)}
          onClick={() => {
            addToken({ kind: "link", href, label: href });
            link("");
          }}
        >
          插入链接
        </button>
        <input value={task} onChange={(e) => check(e.target.value)} placeholder="清单事项" />
        <button
          type="button"
          disabled={!task.trim()}
          onClick={() => {
            set([
              ...flush(),
              {
                kind: "prose",
                id: crypto.randomUUID(),
                segments: [],
                checklist: [{ id: crypto.randomUUID(), text: task, checked: false }],
              },
            ]);
            write("");
            check("");
          }}
        >
          添加事项
        </button>
      </details>
      <select
        aria-label="添加附件"
        value=""
        onChange={(e) => {
          const assetKey = e.target.value as AssetKey;
          const { fileName, mimeType, sizeBytes } = assets[assetKey];
          const id = crypto.randomUUID();
          wait([...pending, id]);
          set([...flush(), { kind: "attachment", id, assetKey, fileName, mimeType, sizeBytes }]);
          write("");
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
      <select
        aria-label="引用网盘"
        value=""
        onChange={(e) => {
          const target = [...s.files, ...s.folders].find((f) => f.id === e.target.value);
          if (target) {
            set([...flush(), { ...asRef(target), id: crypto.randomUUID() }]);
            write("");
          }
        }}
      >
        <option disabled value="">
          引用网盘
        </option>
        {[...s.files, ...s.folders]
          .filter((i) => ctrl.resolveReference(asRef(i)))
          .map((i) => (
            <option key={i.id} value={i.id}>
              {s.spaces.find((v) => v.id === i.spaceId)?.name} / {i.name}
            </option>
          ))}
      </select>
      {stalled && <p>上传暂停，完成后才能发布。</p>}
      {invalid && <p>请先移除不可用的内容。</p>}
      <button
        type="submit"
        className="vb-primary"
        disabled={stalled || invalid || (!blocks.length && !body.trim())}
      >
        {edit ? "保存" : post ? "发布回复" : "发布帖子"}
      </button>
    </form>
  );
}
