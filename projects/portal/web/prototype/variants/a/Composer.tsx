import { Hash, Link2, Paperclip, X } from "lucide-react";
import { useState } from "react";
import { assets } from "../../assets.ts";
import { displayMemberName as nameOf } from "../../store.ts";
import { type Block, type InlineToken, reference } from "../../types.ts";
import { Choices, target } from "./Drive.tsx";
import { fullName, keyed, type Panel, type Thread, useUI } from "./workspace.ts";

type Draft = Extract<Panel, { kind: "发新帖" | "回复" | "编辑" }>;
export function Composer({ draft, post }: { draft: Draft; post?: Thread }) {
  const { state: s, space, searchMembers, finish, resolveReference } = useUI();
  const editing =
    draft.kind === "编辑" ? post?.entries.find((e) => e.id === draft.entryId) : undefined;
  const share = [...s.files, ...s.folders].find((f) => f.id === draft.share);
  const [title, setTitle] = useState(editing?.seq === 1 ? (post?.title ?? "") : "");
  const [parent, setParent] = useState(draft.entryId ?? "");
  const [picker, pick] = useState("");
  const [query, search] = useState("");
  const [confirm, ask] = useState("");
  const [blocks, set] = useState<Block[]>(() => {
    const initial: Block[] = editing
      ? JSON.parse(JSON.stringify(editing.blocks))
      : share
        ? [reference(target(share).targetKind, share.id)]
        : [];
    if (!initial.some((b) => b.kind === "prose"))
      initial.unshift({ kind: "prose", id: crypto.randomUUID(), segments: [""] });
    return initial;
  });
  const live = post?.entries.filter((e) => e.status === "live") ?? [];
  const ready = blocks.filter(
    (b) =>
      b.kind !== "prose" ||
      b.checklist?.length ||
      b.segments.some((t) => typeof t !== "string" || t.trim()),
  );
  const stalled = s.uploadStall && blocks.some((b) => b.kind === "attachment");
  const invalid = blocks.some((b) =>
    b.kind === "reference"
      ? !resolveReference(b)
      : b.kind === "prose" &&
        b.segments.some(
          (t) =>
            typeof t !== "string" &&
            (t.kind === "entry_ref"
              ? !live.some((e) => e.id === t.entryId)
              : t.kind === "mention" &&
                !s.members.some((m) => m.id === t.memberId && m.status === "active")),
        ),
  );
  function tokenLabel(token: Exclude<InlineToken, string>) {
    if (token.kind === "link") return token.label;
    if (token.kind === "entry_ref") return "#" + live.find((e) => e.id === token.entryId)?.seq;
    const member = searchMembers("").find((m) => m.id === token.memberId);
    return member ? "@" + nameOf(member) : "此内容不可用";
  }
  function replace(block: Block) {
    set(blocks.map((b) => (b.id === block.id ? block : b)));
  }
  function append(block: Block) {
    set([...blocks, { ...block, id: crypto.randomUUID() }]);
    pick("");
  }
  function insert(token: InlineToken) {
    const b = blocks.find((b) => b.kind === "prose");
    if (b) replace({ ...b, segments: [...b.segments, token, ""] });
    pick("");
  }
  function publish() {
    if (post && editing)
      finish({
        type: "edit",
        postId: post.id,
        entryId: editing.id,
        title: title || null,
        blocks: ready,
      });
    else if (post)
      finish({ type: "reply", postId: post.id, replyToEntryId: parent || null, blocks: ready });
    else finish({ type: "create-post", spaceId: space.id, title: title || null, blocks: ready });
  }
  return (
    <div className="va-stack">
      {(!post || editing?.seq === 1) && (
        <input
          placeholder="标题（选填）"
          aria-label="标题"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {post && !editing && (
        <select aria-label="回复对象" value={parent} onChange={(e) => setParent(e.target.value)}>
          <option value="">回复整个帖子</option>
          {live.map((e) => (
            <option key={e.id} value={e.id}>
              回复 #{e.seq}
            </option>
          ))}
        </select>
      )}
      {blocks.map((b) =>
        b.kind === "prose" ? (
          <div key={b.id} className="va-stack">
            {keyed(b.segments, (segment) =>
              typeof segment === "string" ? "text" : JSON.stringify(segment),
            ).map(({ value: t, key }, i) =>
              typeof t === "string" ? (
                <textarea
                  key={key}
                  aria-label={i ? "继续输入" : "正文"}
                  rows={i ? 2 : 5}
                  placeholder={i ? "继续输入" : "写下正文，支持 Markdown"}
                  value={t}
                  onChange={(e) =>
                    replace({
                      ...b,
                      segments: b.segments.map((v, j) => (i === j ? e.target.value : v)),
                    })
                  }
                />
              ) : (
                <button
                  type="button"
                  key={key}
                  onClick={() => replace({ ...b, segments: b.segments.filter((_, j) => j !== i) })}
                >
                  {tokenLabel(t)}
                  <X />
                </button>
              ),
            )}
            {b.checklist?.map((item) => (
              <div key={item.id} className="va-line">
                <input
                  value={item.text}
                  aria-label="清单项"
                  onChange={(e) =>
                    replace({
                      ...b,
                      checklist: b.checklist?.map((v) =>
                        v.id === item.id ? { ...v, text: e.target.value } : v,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  aria-label="移除清单项"
                  onClick={() =>
                    replace({ ...b, checklist: b.checklist?.filter((v) => v.id !== item.id) })
                  }
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="va-between" key={b.id}>
            {b.kind === "attachment" ? b.fileName : (resolveReference(b)?.name ?? "此内容不可用")}
            <button
              type="button"
              onClick={() => {
                if (b.kind === "reference" && confirm !== b.id) {
                  ask(b.id);
                  return;
                }
                set(blocks.filter((v) => v.id !== b.id));
                ask("");
              }}
            >
              {confirm === b.id ? "确认移除" : "移除"}
            </button>
          </div>
        ),
      )}
      <div className="va-wrap">
        {["提及", "链接", "清单", "附件", "引用网盘", ...(post ? ["引用楼层"] : [])].map(
          (label) => (
            <button
              key={label}
              type="button"
              aria-pressed={picker === label}
              onClick={() => {
                search("");
                if (label === "清单") {
                  const b = blocks.find((b) => b.kind === "prose");
                  if (b)
                    replace({
                      ...b,
                      checklist: [
                        ...(b.checklist ?? []),
                        { id: crypto.randomUUID(), text: "", checked: false },
                      ],
                    });
                  pick("");
                  return;
                }
                pick(picker === label ? "" : label);
              }}
            >
              {label === "提及" ? (
                "@"
              ) : label === "链接" ? (
                <Link2 />
              ) : label === "引用楼层" ? (
                <Hash />
              ) : label === "附件" ? (
                <Paperclip />
              ) : null}
              {label}
            </button>
          ),
        )}
      </div>
      {picker === "附件" && (
        <Choices
          pick={(assetKey) => {
            const { fileName, mimeType, sizeBytes } = assets[assetKey];
            append({ kind: "attachment", id: assetKey, fileName, mimeType, sizeBytes, assetKey });
          }}
        />
      )}
      {picker === "提及" && (
        <div>
          <input
            type="search"
            aria-label="搜索成员"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {searchMembers(query).map((m) => (
            <button
              className="va-choice"
              type="button"
              key={m.id}
              onClick={() => insert({ kind: "mention", memberId: m.id })}
            >
              {fullName(m)}
            </button>
          ))}
        </div>
      )}
      {picker === "引用楼层" && (
        <div className="va-wrap">
          {live.map((e) => (
            <button
              type="button"
              key={e.id}
              onClick={() => insert({ kind: "entry_ref", entryId: e.id })}
            >
              #{e.seq}
            </button>
          ))}
        </div>
      )}
      {picker === "链接" && (
        <form
          className="va-stack"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const href = String(data.get("href"));
            insert({ kind: "link", href, label: String(data.get("label")) || href });
          }}
        >
          <input name="href" type="url" placeholder="https://" pattern="https?://.+" required />
          <input name="label" placeholder="链接文字" />
          <button type="submit">插入链接</button>
        </form>
      )}
      {picker === "引用网盘" && (
        <div>
          {[...s.folders, ...s.files]
            .filter((f) => f.status === "live")
            .map((f) => (
              <button
                type="button"
                className="va-choice"
                key={f.id}
                onClick={() => append(reference(target(f).targetKind, f.id))}
              >
                {s.spaces.find((v) => v.id === f.spaceId)?.name} / {f.name}
              </button>
            ))}
        </div>
      )}
      {stalled && <p>上传已暂停。恢复上传或移除附件后再发布。</p>}
      {invalid && <p>请移除不可用的引用或提及。</p>}
      <button
        type="button"
        className="va-primary"
        disabled={
          !ready.length ||
          stalled ||
          invalid ||
          !!confirm ||
          ready.some((b) => b.kind === "prose" && b.checklist?.some((i) => !i.text.trim()))
        }
        onClick={publish}
      >
        {editing ? "保存" : "发布"}
      </button>
    </div>
  );
}
