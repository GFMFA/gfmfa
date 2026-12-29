import type { EditorView } from "prosemirror-view";
import { useLayoutEffect, useRef, useState } from "react";
import type { Block, Prose } from "../content.ts";
import type { Asset } from "../handles.ts";
import { reference } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import Attachments, { attached, type DraftFile, existingFiles } from "./Attachments.tsx";
import { call, useTask } from "./api.ts";
import { ErrorText, Switch } from "./Controls.tsx";
import { createEditor, readEditor } from "./editor.ts";
import { Insert, QuickCitations } from "./Insert.tsx";
import { Browse, Links, pointer } from "./References.tsx";
import type { Summary } from "./scope.ts";
import { canSave, deviceStorage } from "./session.ts";

interface Props {
  space: Summary;
  me: string;
  post?: string;
  replyTo?: Entry;
  edit?: Entry;
  assets?: Record<string, Asset>;
  shared?: DriveItem;
  photos?: boolean;
  frozen?: boolean;
  entries?: Entry[];
  close: () => void;
  sent: (post: string, entry: string) => void;
}

function compose(text: Prose, previous: Block[]) {
  const id = text.id;
  const blank =
    text.data.length === 1 && text.data[0].kind === "paragraph" && !text.data[0].content.length;
  return previous.some((b) => b.id === id)
    ? previous.map((b) => (b.id === id ? text : b))
    : blank && previous.length
      ? previous
      : [text, ...previous];
}

function useDraft({ me, space, post, shared, edit, replyTo, assets = {} }: Props) {
  const key = [
    "draft",
    me,
    space.id,
    space.accessSince,
    post ?? "new",
    shared ? `share:${shared.id}` : edit ? `edit:${edit.id}` : (replyTo?.id ?? ""),
  ].join(":");
  const [draft] = useState<{
    operation: string;
    sourceGroup: string;
    title: string;
    version?: number;
    parts?: Block[];
    uploads?: DraftFile[];
    block?: Prose;
  }>(
    () =>
      JSON.parse(deviceStorage(() => localStorage.getItem(key)) ?? "null") ?? {
        operation: crypto.randomUUID(),
        sourceGroup: crypto.randomUUID(),
        title: edit?.title ?? "",
        version: edit?.version,
        parts: shared ? [pointer(shared)] : edit?.blocks,
        ...(edit ? existingFiles(edit.blocks, assets) : {}),
      },
  );
  const [id] = useState(() => draft.block?.id ?? crypto.randomUUID());
  return { key, draft, id };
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

export default function Composer(props: Props) {
  const {
    space,
    post,
    photos = false,
    frozen = !!space.archived,
    replyTo,
    edit,
    assets = {},
    entries = [],
    close,
    sent,
  } = props;
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const { draft, key, id } = useDraft(props);
  const [uploads, update] = useState(draft.uploads ?? []);
  const [mode, select] = useState<"regular" | "photos">(photos ? "photos" : "regular");
  const [parts, setParts] = useState(draft.parts ?? []);
  const [browse, pick] = useState(false);
  function change(next: Block[]) {
    draft.parts = next;
    setParts(next);
    write.current();
  }
  const links = parts.filter(reference);
  const [title, setTitle] = useState(draft.title);
  const [saveError, setSaveError] = useState("");
  const write = useRef<() => void>(() => {});
  const removed = useRef(false);
  const [picker, setPicker] = useState<"" | "@" | "#" | "link">("");
  const task = useTask();

  useLayoutEffect(() => {
    if (!host.current) return;
    let timeout: number | undefined;
    const flush = () => {
      window.clearTimeout(timeout);
      if (!canSave(space.id, post) || removed.current || timeout === undefined) return;
      timeout = undefined;
      draft.block = readEditor(view, id)[0];
      const saved = deviceStorage(() => {
        localStorage.setItem(key, JSON.stringify(draft));
        return true;
      });
      setSaveError(saved ? "" : "本机无法保存草稿，请先复制正文。");
    };
    const queue = () => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(flush, 180);
    };
    write.current = queue;
    window.addEventListener("pagehide", flush);
    const view = createEditor(host.current, draft.block, queue, (trigger) => {
      if (trigger === "@" || post) setPicker(trigger);
    });
    editor.current = view;
    const detach = keepCaretVisible(view);
    if (post) {
      view.focus();
      view.dom.scrollIntoView({ block: "nearest" });
    }
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
      detach?.();
      view.destroy();
    };
  }, [post, key, id, draft, space.id]);

  useLayoutEffect(() => {
    editor.current?.setProps({ editable: () => !frozen });
  }, [frozen]);
  return (
    <form
      className={post ? "stack reply-box" : "stack compose"}
      onSubmit={(event) => {
        event.preventDefault();
        if (frozen || uploads.some((row) => !row.handle)) return;
        task.run(async () => {
          if (!editor.current) return;
          const [text] = readEditor(editor.current, id);
          const blocks = compose(text, attached(uploads, parts, assets, draft.sourceGroup));
          if (edit) {
            await call("revise", {
              id: edit.id,
              version: draft.version ?? edit.version,
              blocks,
              title: edit.seq === 1 ? title : undefined,
            });
            removed.current = true;
            deviceStorage(() => localStorage.removeItem(key));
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
          removed.current = true;
          deviceStorage(() => localStorage.removeItem(key));
          sent(result.post, result.entry);
        });
      }}
    >
      {post && edit?.seq !== 1 ? (
        <div className="row wrap target">
          <span className="pin">
            {edit ? `编辑 #${edit.seq}` : replyTo ? `回复 #${replyTo.seq}` : "写回复"}
          </span>
          {!frozen && mode === "regular" && (
            <QuickCitations
              entries={entries}
              editor={editor}
              picker={picker}
              setPicker={setPicker}
            />
          )}
        </div>
      ) : (
        <label>
          标题 <small>选填</small>
          <input
            readOnly={frozen}
            maxLength={200}
            value={title}
            onChange={(e) => {
              draft.title = e.target.value;
              setTitle(draft.title);
              write.current();
            }}
          />
        </label>
      )}
      {!frozen && (
        <div className="row wrap">
          <Switch
            name="撰写方式"
            items={{ regular: "常规撰写", photos: "传图附来源" }}
            select={select}
            active={mode}
          />
          <button type="button" className="link end" onClick={() => pick(true)}>
            插入网盘链接
          </button>
        </div>
      )}
      {!frozen && mode === "regular" && (
        <Insert
          post={post}
          before={edit?.seq}
          editor={editor}
          picker={picker}
          setPicker={setPicker}
        />
      )}
      <div ref={host} />
      {!!links.length && (
        <Links
          current={space.id}
          links={links}
          remove={frozen ? undefined : (id) => change(parts.filter((part) => part.id !== id))}
        />
      )}
      <Attachments
        assets={assets}
        space={space.id}
        post={post}
        frozen={frozen}
        photos={mode === "photos"}
        rows={uploads}
        change={(rows) => {
          draft.uploads = rows;
          update(rows);
          write.current();
        }}
      />
      {browse && !frozen && (
        <Browse
          current={space.id}
          choose={(part) => {
            change([...parts, part]);
            pick(false);
          }}
          close={() => pick(false)}
        />
      )}
      {frozen && (
        <small role="status">
          {!post && "空间已归档，暂时不能发布。"}
          {!saveError && "草稿已留在本机。"}
        </small>
      )}
      <ErrorText message={task.error || saveError} />
      <Submission
        close={close}
        edit={edit}
        post={post}
        frozen={frozen}
        task={task}
        uploads={uploads}
        title={title}
        editor={editor}
      />
    </form>
  );
}

function Submission({
  close,
  edit,
  post,
  frozen,
  task,
  uploads,
  title,
  editor,
}: Pick<Props, "close" | "edit" | "post" | "frozen"> & {
  task: ReturnType<typeof useTask>;
  uploads: DraftFile[];
  title: string;
  editor: React.RefObject<EditorView | null>;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="row">
      <button type="button" className="end" onClick={close}>
        取消
      </button>
      {frozen ? (
        <button
          type="button"
          className="primary"
          onClick={() =>
            task.run(async () => {
              await navigator.clipboard.writeText(
                // biome-ignore lint/performance/useDomNodeTextContent: copying needs rendered paragraph breaks and token labels.
                [title, editor.current?.dom.innerText].filter(Boolean).join("\n"),
              );
              setCopied(true);
            })
          }
        >
          {copied ? "已复制" : "复制草稿"}
        </button>
      ) : (
        <button
          type="submit"
          className="primary"
          disabled={task.busy || uploads.some((row) => !row.handle)}
        >
          {edit ? "保存修改" : post ? "发送回复" : "发布帖子"}
        </button>
      )}
    </div>
  );
}
