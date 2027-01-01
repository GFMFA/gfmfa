import type { EditorView } from "prosemirror-view";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Calls } from "../http.ts";
import type { Entry } from "../records.ts";
import { call, HttpError, useLoad } from "./api.ts";
import { ErrorText, FormDialog, hidePopover, MoreIcon, Popover } from "./Controls.tsx";
import { useReturnToWriting } from "./draft.ts";
import {
  type EditorStyles,
  format,
  insert,
  plainTextOnly,
  relabel,
  type TokenItem,
  tokens,
} from "./editor.ts";
import { Picker } from "./Picker.tsx";
import { glideHandlers, Icon } from "./ui.tsx";

type Trigger = "" | "@" | "#" | "link";

function collectTargets(views: Map<string, EditorView>) {
  const original = new WeakSet<TokenItem>();
  const members = new Set<string>();
  const entries = new Set<string>();
  for (const view of views.values()) {
    for (const { item } of tokens(view)) {
      original.add(item);
      if (item.kind === "mention") members.add(item.member);
      else entries.add(item.entry);
    }
  }
  return { original, members, entries };
}

function labels(
  targets: ReturnType<typeof collectTargets>,
  result: Calls["draftLabels"]["output"] | undefined,
  denied: boolean,
) {
  return (item: TokenItem) => {
    if (denied) return "此内容不可用";
    const mention = item.kind === "mention";
    const id = mention ? item.member : item.entry;
    if (!(mention ? targets.members : targets.entries).has(id)) return;
    const value = mention ? result?.names[id] : result?.numbers[id];
    // A later selection has its own label, unless the target is no longer available.
    if (result && !value) return "此内容不可用";
    if (!targets.original.has(item)) return;
    return value ? (mention ? "@" : "#") + value : "此内容不可用";
  };
}

async function resolveTargets(input: Calls["draftLabels"]["input"]) {
  try {
    return await call("draftLabels", input);
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 404 && !e.action)) throw e;
  }
  const { members, citations } = input;
  const [people, rows] = await Promise.all([
    members.length ? call("directory", {}) : [],
    citations ? call("citations", { id: citations.id, before: citations.before }) : [],
  ]);
  return {
    names: Object.fromEntries(people.map((p) => [p.id, p.displayName || p.realName])),
    numbers: Object.fromEntries(rows.map((row) => [row.id, row.seq])),
  };
}

export function DraftTargets({
  views,
  post,
  before,
}: Pick<Options, "post" | "before"> & { views: RefObject<Map<string, EditorView>> }) {
  const [error, change] = useState("");
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      const targets = collectTargets(views.current);
      const { members, entries } = targets;
      if (!members.size && !entries.size) return change("");
      let result: Calls["draftLabels"]["output"] | undefined;
      let message = "";
      let denied = false;
      try {
        result = await resolveTargets({
          members: [...members],
          citations: post && entries.size ? { id: post, before, entries: [...entries] } : undefined,
        });
      } catch (e) {
        message = (e as Error).message;
        denied = e instanceof HttpError && [401, 403, 404].includes(e.status);
      }
      if (current !== revision) return;
      const resolve = labels(targets, result, denied);
      for (const view of views.current.values()) relabel(view, resolve);
      change(message);
    }
    retry.current = refresh;
    void refresh();
    window.addEventListener("hq-refresh", refresh);
    return () => {
      revision++;
      window.removeEventListener("hq-refresh", refresh);
    };
  }, [views, post, before]);
  return <ErrorText message={error} retry={() => retry.current()} />;
}
interface Options {
  editor: RefObject<EditorView | null>;
  picker: Trigger;
  post?: string;
  before?: number;
  setPicker: (name: Trigger) => void;
}

function Mention({
  privateSpace,
  select,
  close,
}: {
  privateSpace?: string;
  select: (member: string, name: string) => void;
  close: () => void;
}) {
  const list = useLoad("directory", {});
  if (!list.data) return <ErrorText message={list.error} retry={list.reload} />;
  return (
    <Picker
      title="提及成员"
      mentionSpace={privateSpace}
      close={close}
      people={list.data}
      select={(p) => select(p.id, p.displayName || p.realName)}
    />
  );
}

function Web({
  select,
  close,
}: {
  select: (url: string, label: string) => void;
  close: () => void;
}) {
  const [error, setError] = useState("");
  return (
    <FormDialog
      title="网页链接"
      submit="插入链接"
      error={error}
      close={close}
      onSubmit={(_, data) => {
        const url = URL.parse(String(data.get("url")));
        if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
          setError("请输入不含登录信息的 HTTP 或 HTTPS 网址。");
          return;
        }
        select(url.href, String(data.get("label")).trim() || url.host);
      }}
    >
      <label>
        网址
        <input name="url" type="url" required />
      </label>
      <label>
        链接文字 <small>选填</small>
        <input name="label" />
      </label>
    </FormDialog>
  );
}

type References = Options & { entries: Entry[]; replyingTo?: string };

function Citations({
  post,
  before,
  entries,
  replyingTo,
  editor,
  setPicker,
}: References & { post: string }) {
  const list = useLoad("citations", { id: post, before });
  const available = (list.data ?? entries).toSorted((a, b) => b.seq - a.seq);
  const addressed = available.findIndex((row) => row.id === replyingTo);
  if (addressed > 0) available.unshift(...available.splice(addressed, 1));
  return (
    <>
      <ErrorText message={list.error} retry={list.reload} />
      {available.map((row) => (
        <button
          type="button"
          key={row.id}
          className="citation-option"
          aria-label={`引用 #${row.seq}`}
          onClick={() => {
            setPicker("");
            if (editor.current)
              insert(editor.current, { kind: "citation", entry: row.id }, `#${row.seq}`, true);
          }}
        >
          <span>#{row.seq}</span>
          <span>{row.summary}</span>
        </button>
      ))}
      {!available.length && !list.error && (
        <span>{list.data ? "没有可引用的内容。" : "正在读取引用…"}</span>
      )}
    </>
  );
}

const formats = [
  ["bold", "加粗", "M6 10h5.5a3.3 3.3 0 1 0 0-6.6H6v13.2h6a3.3 3.3 0 0 0 0-6.6h-1"],
  ["italic", "斜体", "M9 3.5h7M4 16.5h7M12 3.5l-4 13"],
  ["strike", "删除线", "M14 6C13 2 6 2 6 6c0 3 3 3 5 4M3 10h14M6 14c1 4 9 3 8-1"],
  ["code", "行内代码", "M6 6l-4 4 4 4M14 6l4 4-4 4M12 3 8 17"],
  ["heading", "小标题", "M4 4v12M4 10h12M16 4v12"],
  ["quote", "引用段落", "M4 5h5v5l-4 5m-1-5V5m0 5h5m3-5h5v5l-4 5m-1-5V5m0 5h5"],
  ["bullet", "无序列表", "M3 5h.5M3 10h.5M3 15h.5M7 5h10M7 10h10M7 15h10"],
  ["ordered", "有序列表", "M2 4l1.5-1v5M2 12q3-2 3 1l-3 3h3M9 6h8M9 14h8"],
  ["check", "清单", "M16 10v6H4V4h8M8 9l2.5 2.5L17 5"],
  ["codeBlock", "代码段", ""],
  ["paragraph", "普通段落", ""],
] as const;

function Formatting({ editor, styles }: Pick<Options, "editor"> & { styles: EditorStyles }) {
  function tool([name, label, icon]: (typeof formats)[number], menu: boolean) {
    const mark = ["bold", "italic", "strike", "code"].includes(name);
    const losesTarget = plainTextOnly(name) && styles.hasTargets;
    return (
      <button
        key={name}
        aria-label={label}
        title={losesTarget ? "这段含有提及、链接或引用，不能转为纯文本" : label}
        type="button"
        aria-pressed={styles.block === name || styles.marks.includes(name)}
        disabled={losesTarget || (mark ? plainTextOnly(styles.block) : styles.block === "cell")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          hidePopover(event);
          if (editor.current) format(editor.current, name);
        }}
      >
        {menu ? (
          label
        ) : (
          <Icon d={icon} size={18} view={20} width={name === "bold" ? 2.4 : 1.65} round />
        )}
      </button>
    );
  }
  return (
    <>
      {formats.slice(0, 3).map((item) => tool(item, false))}
      <span className="format-wide">{formats.slice(3, 9).map((item) => tool(item, false))}</span>
      <Popover className="more" label="更多格式" caption={<MoreIcon />}>
        <span className="extra-formats">{formats.slice(3, 9).map((item) => tool(item, true))}</span>
        {formats.slice(9).map((item) => tool(item, true))}
      </Popover>
    </>
  );
}

export function Insert(
  options: References & { privateSpace?: string; styles: EditorStyles; children: ReactNode },
) {
  const { editor, picker, setPicker, post, before } = options;
  useReturnToWriting(editor, picker === "@" || picker === "link");
  const close = useCallback(() => {
    setPicker("");
    editor.current?.focus();
  }, [editor, setPicker]);
  const plain = plainTextOnly(options.styles.block);
  const toolGlide = glideHandlers(
    ":scope > button:enabled:not(.check-draft), :scope > .format-wide > button:enabled, :scope > .target > button:enabled",
    { skip: '[aria-pressed="true"], :has(+ :popover-open)' },
  );
  return (
    <>
      <div className="row wrap format-tools glide-x" {...toolGlide}>
        <Formatting editor={editor} styles={options.styles} />
        <span aria-hidden="true" className="divider" />
        <button
          type="button"
          disabled={plain}
          aria-label="@ 提及成员"
          title="提及成员"
          onClick={() => setPicker("@")}
        >
          @
        </button>
        <button
          type="button"
          disabled={plain}
          aria-label="网页链接"
          title="网页链接"
          onClick={() => setPicker("link")}
        >
          <Icon
            d="M8 6l2-2a4.24 4.24 0 0 1 6 6l-2 2M12 14l-2 2a4.24 4.24 0 1 1-6-6l2-2M7.5 12.5l5-5"
            size={18}
            view={20}
            width={1.6}
            round
          />
        </button>
        {post && before !== 1 && !plain && (
          <fieldset className="target" aria-label="帖内引用">
            <Popover
              className="more"
              label="# 帖内引用"
              caption={<span title="帖内引用">#</span>}
              open={picker === "#"}
              onOpenChange={(show) => {
                if (show) setPicker("#");
                else if (picker === "#") setPicker("");
              }}
              onEscape={close}
            >
              {picker === "#" && <Citations {...options} post={post} />}
            </Popover>
          </fieldset>
        )}
        {options.children}
      </div>
      {picker === "@" && (
        <Mention
          privateSpace={options.privateSpace}
          close={close}
          select={(member, name) => {
            close();
            if (editor.current) insert(editor.current, { kind: "mention", member }, `@${name}`);
          }}
        />
      )}
      {picker === "link" && (
        <Web
          close={close}
          select={(url, label) => {
            close();
            if (editor.current)
              insert(editor.current, { kind: "web", id: crypto.randomUUID(), url, label }, label);
          }}
        />
      )}
    </>
  );
}
