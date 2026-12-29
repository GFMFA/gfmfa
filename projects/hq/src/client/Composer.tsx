import type { EditorView } from "prosemirror-view";
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Prose } from "../content.ts";
import { reference } from "../projections.ts";
import type { Entry } from "../records.ts";
import { Arrange } from "./Arrange.tsx";
import { useAttachments } from "./Attachments.tsx";
import { call, HttpError, useLoad, useTask } from "./api.ts";
import { Confirm, ErrorText, Popover } from "./Controls.tsx";
import { DraftPreview } from "./DraftPreview.tsx";
import { type Destination, text, useDraft } from "./draft.ts";
import { blankParagraph, createEditor } from "./editor.ts";
import { ReadContext } from "./Inline.tsx";
import { DraftTargets, Insert } from "./Insert.tsx";
import { historicalName } from "./Profiles.tsx";
import { Browse, Link, type ResolvedLinks, useDriveLinks } from "./References.tsx";
import "./composer.css";

interface Props extends Destination {
  refresh?: () => void;
  photos?: boolean;
  frozen?: boolean;
  entries?: Entry[];
  close: () => void;
  sent: (post: string, entry: string) => void;
}

function keepCaretVisible(view: EditorView) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const resize = () => {
    if (!view.hasFocus() || viewport.scale !== 1) return;
    const caret = view.coordsAtPos(view.state.selection.head);
    const start = viewport.offsetTop + 16;
    const end = viewport.offsetTop + viewport.height - 24;
    const send = view.dom
      .closest("form")
      ?.querySelector("button[type=submit]")
      ?.getBoundingClientRect();
    const bottom =
      send && send.bottom - caret.top <= end - start
        ? Math.max(caret.bottom, send.bottom)
        : caret.bottom;
    const offset = bottom > end ? bottom - end : Math.min(0, caret.top - start);
    if (offset)
      (view.dom.closest("dialog") ?? window).scrollBy({ top: offset, behavior: "instant" });
  };
  viewport.addEventListener("resize", resize);
  return () => viewport.removeEventListener("resize", resize);
}

function Passage({
  part,
  passages,
  picker,
  post,
  frozen,
  number,
}: {
  part: Prose;
  passages: ReturnType<typeof useDraft>["passages"];
  picker: (key: "@" | "#" | "") => void;
  post?: string;
  frozen: boolean;
  number: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [initial] = useState(part);
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = createEditor(
      host.current,
      initial,
      passages.changed,
      (trigger) => {
        if (trigger === "@" || post) picker(trigger);
      },
      passages.selection,
      passages.initial(initial.id),
    );
    const release = passages.attach(initial.id, view);
    const detach = keepCaretVisible(view);
    return () => {
      detach?.();
      release();
      view.destroy();
    };
  }, [initial, post, passages, picker]);
  useLayoutEffect(() => {
    const view = passages.at(initial.id);
    view?.setProps({
      editable: () => !frozen,
      attributes: ({ doc }) => ({
        role: "textbox",
        "aria-multiline": "true",
        "aria-readonly": String(frozen),
        "data-empty": String(blankParagraph(doc)),
        "aria-placeholder": number === 1 ? "正文" : "继续写…",
        "aria-label": number === 1 ? "正文" : `正文 ${number}`,
      }),
    });
  }, [passages, initial, frozen, number]);
  return (
    <div
      ref={host}
      onFocusCapture={() => {
        passages.focus(initial.id);
      }}
    />
  );
}

export default function Composer(props: Props) {
  const [generation, restart] = useState(0);
  return <Writing key={generation} {...props} restart={() => restart(generation + 1)} />;
}

async function save(
  { space, post, edit, refresh, replyTo, sent }: Props,
  draft: ReturnType<typeof useDraft>,
) {
  const { title, forget } = draft;
  const blocks = draft.blocks();
  if (edit) {
    try {
      await call("revise", {
        id: edit.id,
        version: draft.version ?? edit.version,
        blocks,
        title: edit.seq === 1 ? title : undefined,
      });
    } catch (error) {
      if (error instanceof HttpError && error.status === 409) refresh?.();
      throw error;
    }
    if (!draft.active.current) return;
    forget();
    sent(edit.post, edit.id);
    return;
  }
  const result = await call("publish", {
    space: space.id,
    operation: draft.operation,
    title: post ? undefined : title,
    post,
    blocks,
    replyTo: replyTo?.id,
  });
  if (!draft.active.current) return;
  forget();
  sent(result.post, result.entry);
}

function Contents({
  draft,
  current,
  post,
  setPicker,
  frozen,
  links,
  files,
}: {
  draft: ReturnType<typeof useDraft>;
  current: string;
  post?: string;
  setPicker: (key: "@" | "#" | "") => void;
  frozen: boolean;
  links?: ResolvedLinks;
  files: ReturnType<typeof useAttachments>;
}) {
  const { passages, uploads } = draft;
  let passage = 0;
  return (
    <div
      className="draft-body"
      onPasteCapture={(event) => {
        if (frozen || !(event.target instanceof HTMLElement) || !event.target.isContentEditable)
          return;
        const images = Array.from(event.clipboardData.files).filter((file) =>
          file.type.startsWith("image/"),
        );
        if (!images.length) return;
        event.preventDefault();
        event.stopPropagation();
        void files.add(images);
      }}
    >
      {draft.visible.map((part) => {
        if (text(part))
          return (
            <Passage
              key={part.id}
              part={part}
              passages={passages}
              picker={setPicker}
              post={post}
              frozen={frozen}
              number={++passage}
            />
          );
        if ("type" in part && reference(part))
          return (
            <Link
              key={part.id}
              current={current}
              items={links}
              part={part}
              remove={frozen ? undefined : () => draft.remove(part.id)}
            />
          );
        const file = uploads.find((row) => row.id === part.id);
        return file ? files.preview(file) : null;
      })}
    </div>
  );
}

function ReplyCaption({
  target,
  author,
}: {
  target: Pick<Entry, "seq" | "summary">;
  author: { name: string; active: boolean };
}) {
  return (
    <div className="reply-context">
      <strong>
        回复 {historicalName(author.name, author.active)} · #{target.seq}
      </strong>
      <span>{target.summary}</span>
    </div>
  );
}

function ReplyOnAnotherPage({ post, id }: { post: string; id: string }) {
  const { data, error, reload } = useLoad("readPost", { id: post, target: id });
  // The reader refreshes its current page only, never this second page.
  useEffect(() => {
    window.addEventListener("hq-refresh", reload);
    return () => window.removeEventListener("hq-refresh", reload);
  }, [reload]);
  const target = data?.replies.find((row) => row.id === id && !row.unavailable);
  if (data && target) return <ReplyCaption target={target} author={data.bylines[target.author]} />;
  if (error && error !== "此内容不可用") return <ErrorText message={error} retry={reload} />;
  return <span>{data || error ? "回复 此内容不可用" : "正在读取回复对象"}</span>;
}

function ReplyContext({ edit, replyTo, entries }: Props) {
  const reading = useContext(ReadContext);
  if (edit) return <span className="pin">编辑 #{edit.seq}</span>;
  if (!replyTo) return null;
  const target = entries?.find((row) => row.id === replyTo.id) ?? reading?.targets[replyTo.id];
  if (target && reading)
    return <ReplyCaption target={target} author={reading.bylines[target.author]} />;
  return <ReplyOnAnotherPage post={replyTo.post} id={replyTo.id} />;
}

function AttachmentPicker({
  mode,
  select,
  children,
}: {
  mode: "regular" | "photos";
  select: (key: "regular" | "photos") => void;
  children: ReactNode;
}) {
  return (
    <div className="row draft-add">
      {children}
      <Popover label="撰写方式" caption="" className="link choose-kind">
        {(["regular", "photos"] as const).map((key) => {
          const label = key === "regular" ? "常规撰写" : "传图附来源";
          return (
            <button
              type="button"
              key={key}
              aria-label={label}
              aria-pressed={key === mode}
              onClick={(event) => {
                select(key);
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
              }}
            >
              {label}
              <small>{key === "regular" ? "添加任意文件" : "只选图片，展开来源网址"}</small>
            </button>
          );
        })}
      </Popover>
    </div>
  );
}

function DraftNotice({
  draft,
  frozen,
  post,
}: {
  draft: ReturnType<typeof useDraft>;
  frozen: boolean;
  post?: string;
}) {
  if (frozen)
    return (
      <small role="status">
        {!post && "空间已归档，暂时不能发布。"}
        {!draft.saveError && "草稿已留在本机。"}
        {!!draft.uploads.length && "复制草稿只复制文字，附件请另存。"}
      </small>
    );
  if (!draft.discard) return null;
  return (
    <div className="row">
      <small role="status">
        已移除{draft.discard.upload ? `「${draft.discard.upload.name}」` : "网盘链接"}
      </small>
      <button className="link" type="button" onClick={draft.restore}>
        撤销移除
      </button>
    </div>
  );
}

function Writing(props: Props & { restart: () => void }) {
  const {
    space,
    post,
    photos = false,
    frozen: locked = !!space.archived,
    edit,
    assets = {},
    entries = [],
    close,
  } = props;
  const draft = useDraft(props);
  const { views, editor, title, uploads, saveError, forget } = draft;
  const conflict = edit && draft.version !== undefined && draft.version !== edit.version;
  const frozen = locked || !!conflict;
  const [mode, select] = useState<"regular" | "photos">(photos ? "photos" : "regular");
  const [browse, pick] = useState(false);
  const [arranging, arrange] = useState(false);
  const ids = draft.visible.flatMap((part) =>
    "type" in part && reference(part) ? [part.data.target] : [],
  );
  const links = useDriveLinks(ids);
  const files = useAttachments({
    assets,
    space: space.id,
    post,
    frozen,
    photos: mode === "photos",
    rows: uploads,
    change: draft.updateFiles,
    removed: draft.discard?.part.id,
    remove: draft.remove,
  });
  const [picker, setPicker] = useState<"" | "@" | "#" | "link">("");
  const task = useTask();
  const pending = uploads.some((row) => !row.handle);

  function submit() {
    if (frozen || pending) return;
    task.run(() => save(props, draft));
  }
  return (
    <form
      className={post ? "stack reply-box" : "stack compose"}
      aria-busy={task.busy}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <fieldset className="draft-fields" disabled={task.busy}>
        {conflict && (
          <p role="alert" className="error">
            已发布第 {edit.version} 版，本机草稿基于第 {draft.version} 版。
          </p>
        )}
        {post && edit?.seq !== 1 ? (
          <ReplyContext {...props} />
        ) : (
          <label>
            标题 <small>选填</small>
            <input
              readOnly={frozen}
              maxLength={200}
              value={title}
              onChange={(e) => draft.rename(e.target.value)}
            />
          </label>
        )}
        {!frozen && (
          <Insert
            post={post}
            privateSpace={space.private ? space.id : undefined}
            before={edit?.seq}
            entries={entries}
            replyingTo={props.replyTo?.id}
            editor={editor}
            styles={draft.styles}
            picker={picker}
            setPicker={setPicker}
          >
            <DraftPreview
              draft={draft}
              disabled={pending || draft.written + ids.length + uploads.length === 0}
              picture={files.picture}
              space={space}
              links={links.items}
            />
          </Insert>
        )}
        {arranging && !frozen && (
          <Arrange
            draft={draft}
            picture={files.picture}
            links={links.items}
            close={() => arrange(false)}
          />
        )}
        <Contents
          draft={draft}
          current={space.id}
          post={post}
          setPicker={setPicker}
          frozen={frozen || task.busy}
          links={links.items}
          files={files}
        />
        <DraftNotice draft={draft} frozen={frozen} post={post} />
        <ErrorText message={links.error} retry={links.refresh} />
        {links.items && Object.values(links.items).some((item) => item.space !== space.id) && (
          <small>链接不会授予访问权限。</small>
        )}
        <DraftTargets views={views} post={post} before={edit?.seq} />
        {browse && !frozen && (
          <Browse
            current={space.id}
            choose={(part) => {
              draft.append([part]);
              pick(false);
            }}
            close={() => pick(false)}
          />
        )}
        <ErrorText message={conflict ? saveError : task.error || saveError} />
        <div className="row wrap draft-footer">
          {!frozen && (
            <div className="row wrap draft-insert">
              <AttachmentPicker mode={mode} select={select}>
                {files.choose}
              </AttachmentPicker>
              <button
                type="button"
                className="link"
                aria-label="插入网盘链接"
                onClick={() => pick(true)}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 18 18"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.55"
                  strokeLinejoin="round"
                >
                  <path d="M2 10l2-6h10l2 6v4H2zm0 0h14M12 12h2" />
                </svg>
                网盘链接
              </button>
              {draft.written + ids.length + uploads.length > 1 && (
                <button type="button" className="link" onClick={() => arrange(true)}>
                  调整顺序
                </button>
              )}
            </div>
          )}
          <div className="row wrap draft-actions">
            <span className="draft-audience">
              <strong>{space.name}</strong> · {space.private ? "仅空间成员可见" : "全员可见"}
            </span>
            <Submission
              close={close}
              edit={edit}
              post={post}
              frozen={frozen}
              busy={pending}
              sending={task.busy}
              copy={() => draft.copy(links.resolve)}
              restart={
                conflict && !locked
                  ? () => {
                      forget();
                      props.restart();
                    }
                  : undefined
              }
            />
          </div>
        </div>
      </fieldset>
    </form>
  );
}

function Submission({
  close,
  edit,
  post,
  frozen,
  busy,
  sending,
  copy,
  restart,
}: Pick<Props, "close" | "edit" | "post" | "frozen"> & {
  busy: boolean;
  sending: boolean;
  copy: () => Promise<string | undefined>;
  restart?: () => void;
}) {
  const task = useTask();
  const [copied, setCopied] = useState(false);
  const [discard, ask] = useState(false);
  return (
    <div className="row wrap">
      {discard && edit && restart && (
        <Confirm
          destructive
          title="放弃本机草稿？"
          confirm="确认放弃"
          close={() => ask(false)}
          accept={async () => {
            restart();
          }}
        >
          <p>将从第 {edit.version} 版重新编辑。本机草稿无法恢复，请先复制需要保留的内容。</p>
        </Confirm>
      )}
      <ErrorText message={task.error} />
      {restart && (
        <button type="button" className="link" onClick={() => ask(true)}>
          改用最新版
        </button>
      )}
      <button type="button" className="end" onClick={close}>
        取消
      </button>
      {frozen ? (
        <button
          type="button"
          className="primary"
          onClick={() =>
            task.run(async () => {
              const text = await copy();
              if (text === undefined) return;
              if (!text) throw new Error("草稿中没有可复制的文字。");
              try {
                await navigator.clipboard.writeText(text);
              } catch {
                throw new Error("无法访问剪贴板，请手动选择并复制文字。");
              }
              setCopied(true);
            })
          }
        >
          {copied ? "已复制" : "复制草稿"}
        </button>
      ) : (
        <button type="submit" className="primary" disabled={busy}>
          {sending
            ? edit
              ? "正在保存…"
              : "正在发送…"
            : edit
              ? "保存修改"
              : post
                ? "发送回复"
                : "发布帖子"}
        </button>
      )}
    </div>
  );
}
