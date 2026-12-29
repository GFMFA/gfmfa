import type { EditorView } from "prosemirror-view";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { Entry } from "../records.ts";
import { call, useLoad } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { format, insert, relabel, tokens } from "./editor.ts";
import { Picker } from "./Picker.tsx";

type Candidate = Pick<Entry, "id" | "seq" | "summary">;
type Trigger = "" | "@" | "#" | "link";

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
      const targets = [...views.current.values()].flatMap(tokens);
      if (!targets.length) return;
      try {
        const [people, rows] = await Promise.all([
          targets.some(({ item }) => item.kind === "mention") ? call("directory", {}) : [],
          post && targets.some(({ item }) => item.kind === "citation")
            ? call("citations", { id: post, before })
            : [],
        ]);
        if (current !== revision) return;
        const names = new Map(people.map((p) => [p.id, `@${p.displayName || p.realName}`]));
        const numbers = new Map(rows.map((row) => [row.id, `#${row.seq}`]));
        for (const view of views.current.values()) relabel(view, names, numbers);
        change("");
      } catch (e) {
        if (current === revision) change((e as Error).message);
      }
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
    <Dialog title="网页链接" close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const data = new FormData(event.currentTarget);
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
        <ErrorText message={error} />
        <div className="row">
          <button type="button" className="end" onClick={close}>
            取消
          </button>
          <button type="submit" className="primary">
            插入链接
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Citations({
  post,
  before,
  close,
  cite,
}: {
  post: string;
  before?: number;
  close: () => void;
  cite: (entry: Candidate) => void;
}) {
  const list = useLoad("citations", { id: post, before });
  return (
    <>
      <ErrorText message={list.error} retry={list.reload} />
      <div className="picker panel">
        {list.data?.map((row) => (
          <button
            type="button"
            key={row.id}
            aria-label={`引用 #${row.seq}`}
            onClick={() => cite(row)}
          >
            #{row.seq}　{row.summary}
          </button>
        ))}
        {list.data?.length === 0 && <p>没有可引用的内容。</p>}
        <button type="button" onClick={close}>
          取消
        </button>
      </div>
    </>
  );
}

function citation({ editor, picker, setPicker }: Options) {
  return (entry: Candidate) => {
    setPicker("");
    if (editor.current)
      insert(
        editor.current,
        { kind: "citation", entry: entry.id },
        `#${entry.seq}`,
        picker === "#",
      );
  };
}

type References = Options & { entries: Entry[]; replyingTo?: string };

function QuickCitations({ entries, replyingTo, ...options }: References) {
  const cite = citation(options);
  const addressed = entries.find((row) => row.id === replyingTo);
  const quick = addressed
    ? [addressed, ...entries.filter((row) => row !== addressed).slice(-2)]
    : entries.slice(-3);
  return quick.map((row) => (
    <button
      type="button"
      className="quick-citation"
      key={row.id}
      aria-label={`快速引用 #${row.seq}`}
      onClick={() => cite(row)}
    >
      <span className="cap">#{row.seq}</span>
    </button>
  ));
}

export function Insert(options: References & { privateSpace?: string }) {
  const { editor, picker, setPicker, post, before } = options;
  const close = () => setPicker("");
  const cite = citation(options);
  return (
    <>
      <div className="row wrap format-tools">
        <select
          aria-label="文字格式"
          value=""
          onChange={(e) => {
            if (editor.current) {
              format(editor.current, e.target.value);
              editor.current.focus();
            }
          }}
        >
          <option value="" disabled>
            格式
          </option>
          <optgroup label="文字">
            <option value="bold">加粗</option>
            <option value="italic">斜体</option>
            <option value="strike">删除线</option>
            <option value="code">行内代码</option>
          </optgroup>
          <optgroup label="段落样式">
            <option value="paragraph">普通段落</option>
            <option value="heading">小标题</option>
            <option value="quote">引用段落</option>
            <option value="bullet">无序列表</option>
            <option value="ordered">有序列表</option>
            <option value="check">清单</option>
            <option value="codeBlock">代码段</option>
          </optgroup>
        </select>
        <button type="button" onClick={() => setPicker("@")}>
          @ 提及成员
        </button>
        <button type="button" onClick={() => setPicker("link")}>
          网页链接
        </button>
        {post && before !== 1 && (
          <fieldset className="row wrap target" aria-label="帖内引用">
            <button type="button" onClick={() => setPicker("#")}>
              # 帖内引用
            </button>
            <QuickCitations {...options} />
          </fieldset>
        )}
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
      {post && picker === "#" && (
        <Citations post={post} before={before} close={close} cite={cite} />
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
