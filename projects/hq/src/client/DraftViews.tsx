import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Block, Reference } from "../content.ts";
import type { Asset } from "../handles.ts";
import type { Calls } from "../http.ts";
import { reference } from "../projections.ts";
import type { Entry } from "../records.ts";
import type { AttachmentState } from "./Attachments.tsx";
import { call, HttpError, NetworkError, useLoad } from "./api.ts";
import { Blocks, DraftLabels, ReadContext } from "./Blocks.tsx";
import { Dialog, DialogFooter, ErrorText } from "./Controls.tsx";
import { type DraftState, pointer, type ResolvedLinks, useReturnToWriting } from "./draft.ts";
import { copyText, tokens } from "./editor.ts";
import { Glyph } from "./media.tsx";
import { Avatar, historicalName } from "./Profiles.tsx";
import { CurrentMember, Icon, type Summary, VisibleSpaces } from "./ui.tsx";
import "./reading.css";

export function Browse({
  current,
  choose,
  close,
}: {
  current: string;
  choose: (b: Reference) => void;
  close: () => void;
}) {
  const spaces = useContext(VisibleSpaces);
  const [space, change] = useState(current);
  const [parent, open] = useState<string>();
  const list = useLoad("drive", { space, parent });
  return (
    <Dialog title="插入网盘链接" close={close}>
      <div className="stack">
        <label>
          所在空间
          <select
            value={space}
            onChange={(e) => {
              change(e.target.value);
              open(undefined);
            }}
          >
            {spaces.map((room) => (
              <option key={room.id} value={room.id}>
                {room.name}
                {room.private ? "（私密）" : ""}
                {room.archived ? "（已归档）" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="row wrap">
          <button className="link" type="button" onClick={() => open(undefined)}>
            网盘首页
          </button>
          {list.data?.path.map((p) => (
            <button type="button" key={p.id} onClick={() => open(p.id)}>
              {p.name}
            </button>
          ))}
        </div>
        <ErrorText message={list.error} retry={list.reload} />
        <div className="picker">
          {list.data?.items.map((item) => (
            <div className="row list-row" key={item.id}>
              <Glyph folder={item.kind === "folder"} image={item.mime?.startsWith("image/")} />
              {item.kind === "folder" ? (
                <button className="grow" type="button" onClick={() => open(item.id)}>
                  {item.name}
                </button>
              ) : (
                <span className="grow">{item.name}</span>
              )}
              <button
                type="button"
                className="link compact"
                aria-label={`插入${item.name}`}
                onClick={() => choose(pointer(item))}
              >
                插入
              </button>
            </div>
          ))}
          {list.data && !list.data.items.length && (
            <p className="muted">这里没有文件，请换个位置。</p>
          )}
        </div>
        <button type="button" className="end" onClick={close}>
          取消
        </button>
      </div>
    </Dialog>
  );
}

export function useDriveLinks(ids: string[]) {
  const key = JSON.stringify(ids);
  const [loaded, show] = useState<{ key: string; items: ResolvedLinks }>();
  const [error, fail] = useState("");
  const revision = useRef(0);
  const verified = useRef<ResolvedLinks | undefined>(undefined);
  // Copying and foreground refreshes can race. Only the latest read can disclose a name.
  const resolve = useCallback(
    async (destination?: Calls["links"]["input"]["destination"]) => {
      const current = ++revision.current;
      verified.current = {};
      const targets: string[] = JSON.parse(key);
      try {
        const items =
          targets.length || destination ? await call("links", { ids: targets, destination }) : {};
        if (current !== revision.current) return destination ? verified.current : undefined;
        verified.current = items;
        show({ key, items });
        fail("");
        return items;
      } catch (e) {
        if (destination && e instanceof HttpError && e.status === 404) throw e;
        if (current !== revision.current) return;
        show({ key, items: {} });
        fail((e as Error).message);
        if (e instanceof NetworkError || (e instanceof HttpError && e.status >= 500)) return {};
      }
    },
    [key],
  );
  const refresh = useCallback(() => resolve(), [resolve]);
  const active = ids.length > 0;
  useEffect(() => {
    void refresh();
    if (active) window.addEventListener("hq-refresh", refresh);
    return () => {
      revision.current++;
      verified.current = undefined;
      window.removeEventListener("hq-refresh", refresh);
    };
  }, [active, refresh]);
  return { items: loaded?.key === key ? loaded.items : undefined, error, refresh, resolve };
}

export function Link({
  part,
  current,
  items,
  remove,
}: {
  part: Reference;
  current: string;
  items?: ResolvedLinks;
  remove?: () => void;
}) {
  const resolved = items?.[part.data.target];
  const space = useContext(VisibleSpaces).find((row) => row.id === resolved?.space);
  const item = space && resolved;
  const source = space && space.id !== current ? space : undefined;
  return (
    <span className="chip row">
      {item && <Glyph folder={item.kind === "folder"} image={item.mime?.startsWith("image/")} />}
      <span>
        <span>{item?.name ?? (items ? "此内容不可用" : "正在读取")}</span>
        {source && (
          <small>
            {source.name} · {source.private ? "仅该空间成员可见" : "全员可见"}
          </small>
        )}
      </span>
      {remove && (
        <button
          aria-label={`移除链接${item?.name ?? ""}${source ? `，来自${source.name}` : ""}`}
          type="button"
          onClick={remove}
        >
          移除
        </button>
      )}
    </span>
  );
}

export function Arrange({
  draft,
  picture,
  links,
  close,
}: {
  draft: DraftState;
  picture: AttachmentState["picture"];
  links?: ResolvedLinks;
  close: () => void;
}) {
  const [items, order] = useState(draft.sequence);
  function move(from: number, to: number) {
    const next = items.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    order(next);
  }
  return (
    <Dialog title="调整顺序" close={close}>
      <div className="stack">
        <ol className="arrange-list">
          {items.map((part, index) => {
            const file = draft.uploads.find((row) => row.id === part.id);
            const view = draft.views.current.get(part.id);
            const label =
              file?.name ??
              (view
                ? copyText(view)
                : "type" in part && reference(part)
                  ? links?.[part.data.target]?.name
                  : undefined) ??
              "此内容不可用";
            return (
              <li className="row" key={part.id}>
                {file?.image && picture(file)}
                <span className="grow">
                  {label}
                  {file?.caption && <small>{file.caption}</small>}
                </span>
                {[-1, 1].map((step) => {
                  const dest = index + step;
                  return (
                    <button
                      key={step}
                      type="button"
                      disabled={dest < 0 || dest >= items.length}
                      aria-label={(step < 0 ? "上移" : "下移") + label.slice(0, 64)}
                      onClick={(e) => {
                        const item = e.currentTarget.parentElement;
                        move(index, dest);
                        requestAnimationFrame(() => item?.scrollIntoView({ block: "nearest" }));
                      }}
                    >
                      <Icon
                        d="M9 15V3M3 9l6-6 6 6"
                        size={18}
                        round
                        transform={step > 0 ? "rotate(180 9 9)" : undefined}
                      />
                    </button>
                  );
                })}
              </li>
            );
          })}
        </ol>
        <DialogFooter
          close={close}
          submit="完成"
          onConfirm={() => {
            draft.reorder(items.map((item) => item.id));
            close();
          }}
        />
      </div>
    </Dialog>
  );
}

function collectPreviewState(draft: DraftState) {
  const labels = new Map<string, string>();
  for (const view of draft.views.current.values())
    for (const { item, label } of tokens(view))
      labels.set(item.kind === "mention" ? item.member : item.entry, label);
  // Only the local image renderer receives these staged attachments.
  const assets: Record<string, Asset> = {};
  for (const file of draft.uploads) {
    if (!file.handle) continue;
    assets[file.handle] = {
      id: file.handle,
      name: file.name,
      bytes: file.bytes,
      mime: file.mime ?? (file.image ? "image/*" : "application/octet-stream"),
    };
  }
  return { labels, assets };
}

function ReplyRelation({ id, fallback }: { id: string; fallback?: Entry }) {
  const reading = useContext(ReadContext);
  const target = reading?.targets[id] ?? fallback;
  if (!target)
    return (
      <div className="relation">
        <span className="reply-target-preview">回复 此内容不可用</span>
      </div>
    );
  const author = reading?.bylines[target.author];
  const label = author ? `${historicalName(author.name, author.active)} · ` : "";
  return (
    <div className="relation">
      <span className="reply-target-preview">
        回复 {label}#{target.seq}
      </span>
    </div>
  );
}

export function DraftPreview({
  draft,
  disabled,
  picture,
  space,
  links,
  post,
  edit,
  replyTo,
}: {
  draft: DraftState;
  disabled: boolean;
  picture: AttachmentState["picture"];
  space: Summary;
  links?: ResolvedLinks;
  post?: string;
  edit?: Entry;
  replyTo?: Entry;
}) {
  const member = useContext(CurrentMember);
  const [blocks, show] = useState<Block[]>();
  const [error, fail] = useState("");
  function open() {
    try {
      show(draft.blocks());
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  }
  useReturnToWriting(draft.editor, !!blocks);
  function close() {
    show(undefined);
  }
  if (!blocks)
    return (
      <>
        <ErrorText message={error} />
        <button type="button" className="check-draft" disabled={disabled} onClick={open}>
          预览
        </button>
      </>
    );
  const { labels, assets } = collectPreviewState(draft);
  const authorName = member ? member.displayName || member.realName : "";
  const isOpening = !post || edit?.seq === 1;
  const sequence = edit ? `#${edit.seq}` : !post ? "#1" : "预览";
  const replyTarget = replyTo?.id ?? edit?.replyTo;
  return (
    <Dialog title="预览" hideTitle dismissOnOutside close={close}>
      <div className="draft-reading">
        <div className="draft-preview-bar row wrap">
          <span className="draft-preview-title">
            <strong>预览</strong>
            <span aria-hidden="true">·</span>
            <span>{space.name}</span>
          </span>
          <small className="end">{space.private ? "仅空间成员可见" : "全员可见"}</small>
        </div>
        {isOpening && draft.title && <h1>{draft.title}</h1>}
        <div className={isOpening ? "draft-entry opening" : "draft-entry reply"}>
          {member && (
            <header className="row meta">
              <div className="row signature wrap">
                <span className="row byline draft-byline">
                  <Avatar id={member.avatar} name={authorName} />
                  <strong>{authorName}</strong>
                </span>
                <span className="cap sequence">{sequence}</span>
              </div>
            </header>
          )}
          {replyTarget && <ReplyRelation id={replyTarget} fallback={replyTo} />}
          <DraftLabels.Provider value={labels}>
            <Blocks
              blocks={blocks}
              space={space}
              links={links ?? {}}
              assets={assets}
              draftPicture={(id) => {
                const file = draft.uploads.find((item) => item.id === id);
                return file ? picture(file) : null;
              }}
            />
          </DraftLabels.Provider>
        </div>
        <div className="row draft-preview-footer">
          <button type="button" className="end draft-preview-close" onClick={close}>
            继续编辑
          </button>
        </div>
      </div>
    </Dialog>
  );
}
