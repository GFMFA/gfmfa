import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Calls } from "../http.ts";
import type { Order } from "../reading.ts";
import type { Entry } from "../records.ts";
import { call, HttpError, useLoad } from "./api.ts";
import { Blocks, EntryPreview, ReadContext } from "./Blocks.tsx";
import { ErrorText, Loading, OptionMenu, Switch, Unavailable } from "./Controls.tsx";
import { preloadViewer } from "./Page.tsx";
import { Actions, Checklist, ReactionPicker, Responses, Versions } from "./PostControls.tsx";
import { Composer } from "./PostList.tsx";
import { Byline } from "./Profiles.tsx";
import { subscribeLocation, syncLocation } from "./router.ts";
import { deviceStorage, forgetPost, restoreScroll, saveScroll } from "./session.ts";
import { Icon, type Summary, spacePath, stamp } from "./ui.tsx";
import Visuals, { type FilterInput } from "./Visuals.tsx";
import "./reading.css";
import "./identity.css";

type Reading = Calls["readPost"]["output"];
const views = { discussion: "讨论", gallery: "画廊", table: "表格" };
const orderLabels = { oldest: "最早在前", newest: "最新在前", grouped: "按回复分组" };

type PostPath = {
  order: Order;
  view: keyof typeof views;
  gallery: "oldest" | "newest";
  table: "oldest" | "newest";
  target?: string;
  cursor?: string;
  filter: string;
};

function arrive(id: string) {
  const article = document.getElementById(`entry-${id}`);
  if (!article) return false;
  article.focus({ preventScroll: true });
  article.scrollIntoView({ block: "center" });
  article.classList.add("arrival");
  window.setTimeout(() => article.classList.remove("arrival"), 900);
  return true;
}

function readPath(scope: string): PostPath {
  const q = new URLSearchParams(location.search);
  const order = q.get("order");
  const view = q.get("view");
  const key = history.state?.pageKey;
  const cursor = key
    ? (deviceStorage(() => sessionStorage.getItem(`${scope}${key}:cursor`)) ?? undefined)
    : undefined;
  return {
    filter: key ? (deviceStorage(() => sessionStorage.getItem(scope + key)) ?? "") : "",
    view: view === "gallery" || view === "table" ? view : "discussion",
    gallery: q.get("gallery") === "newest" ? "newest" : "oldest",
    table: q.get("table") === "newest" ? "newest" : "oldest",
    order: order === "newest" || order === "grouped" ? order : "oldest",
    cursor,
    target: cursor ? undefined : q.get("target") || undefined,
  };
}

function usePostPath(scope: string) {
  const [path, setPath] = useState(() => readPath(scope));
  const [editing, setEditing] = useState(false);
  const draft = useRef<PostPath | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const commit = useCallback((next: PostPath) => {
    window.clearTimeout(timer.current);
    draft.current = undefined;
    setEditing(false);
    setPath(next);
  }, []);
  useEffect(() => {
    const sync = () => commit(readPath(scope));
    addEventListener("popstate", sync);
    const unsub = subscribeLocation(sync);
    return () => {
      window.clearTimeout(timer.current);
      removeEventListener("popstate", sync);
      unsub();
    };
  }, [scope, commit]);
  function search(filter: string, input?: FilterInput) {
    // Uncommitted IME text belongs only in the field, even across a reload.
    if (input === "composing") {
      window.clearTimeout(timer.current);
      setEditing(true);
      return;
    }
    const current = draft.current ?? path;
    const url = new URL(location.href);
    url.searchParams.delete("target");
    url.searchParams.delete("cursor");
    const pageKey = current.cursor
      ? crypto.randomUUID()
      : (history.state?.pageKey ?? crypto.randomUUID());
    deviceStorage(() => sessionStorage.setItem(scope + pageKey, filter));
    history[current.cursor ? "pushState" : "replaceState"]({ pageKey }, "", url);
    syncLocation();
    const next = { ...current, filter, target: undefined, cursor: undefined };
    if (!filter || !input) return commit(next);
    // Keep history current without rebuilding every reply for each keystroke.
    if (!draft.current) setEditing(true);
    draft.current = next;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => commit(next), 180);
  }
  function go(changes: Partial<Omit<PostPath, "filter">>) {
    const current = draft.current ?? path;
    const url = new URL(location.href);
    const { cursor, ...query } = changes;
    for (const [key, value] of Object.entries(query)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    // Cursors are reader-specific. Put only a shareable target in the address.
    const pageKey = crypto.randomUUID();
    deviceStorage(() => {
      if (current.filter) sessionStorage.setItem(scope + pageKey, current.filter);
      if (cursor) sessionStorage.setItem(`${scope}${pageKey}:cursor`, cursor);
    });
    saveScroll();
    history.pushState({ pageKey }, "", url);
    syncLocation();
    commit({ ...current, ...changes });
  }
  return { path, go, search, editing };
}

function useReading(id: string, path: PostPath, editing: boolean) {
  const { view, target, cursor, filter } = path;
  const order = view === "discussion" ? path.order : path[view];
  const query = { id, order, target, cursor, view, filter: view === "table" ? filter : undefined };
  // A foreground correction can overtake a pending sort or page request.
  const corrected = useRef(0);
  const currentPage = useCallback((p: Reading) => p.through >= corrected.current, []);
  const page = useLoad("readPost", query, currentPage, editing);
  const ready = !editing && page.ready;
  const loaded = page.data;
  const encoded = JSON.stringify(page.applied ?? query);
  const [update, setUpdate] = useState<Calls["changes"]["output"] | null>();
  const denied = update === null;
  useEffect(() => {
    // Once access ends, a response from a pending view change cannot reopen this Post.
    if (denied) return;
    let live = true;
    let revision = 0;
    setUpdate(undefined);
    let reading: Reading | undefined;
    let profiles: string | undefined;
    function refresh() {
      if (!live || !loaded) return;
      const request = ++revision;
      const current = reading ?? loaded;
      pollChanges(
        {
          ...JSON.parse(encoded),
          after: loaded.post.last,
          through: current.through,
          versions: current.linkVersions,
        },
        profiles,
      )
        .then((result) => {
          if (!live || request !== revision) return;
          corrected.current = result.through;
          profiles = result.profiles;
          reading = result.reading ?? reading;
          setUpdate({ ...result, reading });
        })
        .catch((error) => {
          if (!live) return;
          if (error instanceof HttpError && error.status === 404) {
            live = false;
            setUpdate(null);
            forgetPost(loaded.post.id);
            return;
          }
          console.warn("Unable to refresh the open Post. Will retry at the next foreground check.");
        });
    }
    window.addEventListener("hq-refresh", refresh);
    return () => {
      live = false;
      window.removeEventListener("hq-refresh", refresh);
    };
  }, [loaded, encoded, denied]);

  const visible = update?.reading ?? loaded;
  const data =
    visible && update ? { ...visible, post: { ...visible.post, locked: update.locked } } : visible;
  const [readError, errorAt] = useState(0);
  const through = loaded?.through;
  useEffect(() => {
    let current = true;
    if (through)
      call("acknowledge", { post: id, through }).catch(() => {
        if (current) errorAt(through);
      });
    return () => {
      current = false;
    };
  }, [through, id]);

  return {
    data,
    order,
    update,
    loaded: ready ? loaded : undefined,
    ready,
    progress: ready ? "" : page.error ? "未更新" : "正在更新…",
    readError,
    errorAt,
    through,
    error: page.error,
    reload: page.reload,
  };
}

async function pollChanges(query: Calls["changes"]["input"], profiles?: string) {
  try {
    return await call("changes", { ...query, profiles });
  } catch (error) {
    // An older Worker after rollback rejects the extra field on its strict input.
    if (!profiles || !(error instanceof HttpError) || error.status !== 400) throw error;
    return call("changes", query);
  }
}

function Contribution({
  entry,
  reading,
  respond,
  me,
  editable,
  space,
  reload,
}: {
  space: Summary;
  reload: () => void;
  editable: boolean;
  me: string;
  entry: Entry;
  reading: Reading;
  respond?: (entry: Entry) => void;
}) {
  const [edit, editing] = useState(false);
  const [history, show] = useState(false);
  if (entry.unavailable)
    return (
      <article className="muted" tabIndex={-1} id={`entry-${entry.id}`}>
        #{entry.seq} · 此内容不可用
      </article>
    );
  const cls =
    entry.seq === 1
      ? "opening"
      : "group" in entry && entry.group !== entry.seq
        ? "reply child"
        : "reply";
  return (
    <article tabIndex={-1} id={`entry-${entry.id}`} className={cls}>
      <Responses entry={entry} reading={reading} me={me} disabled={!editable}>
        <header className="row meta">
          <div className="row signature wrap">
            <Byline id={entry.author} author={reading.bylines[entry.author]} />
            <span className="cap sequence">#{entry.seq}</span>
            <time className="time" dateTime={new Date(entry.created).toISOString()}>
              {stamp(entry.created)}
            </time>
          </div>
          <div className="row entry-actions end">
            {entry.version > 1 && (
              <button type="button" onClick={() => show(true)}>
                已编辑
              </button>
            )}
            <Actions
              entry={entry}
              space={space}
              me={me}
              reading={reading}
              edit={() => editing(true)}
              reload={reload}
            />
            {editable && <ReactionPicker />}
            {respond && (
              <button type="button" className="link" onClick={() => respond(entry)}>
                回复
              </button>
            )}
          </div>
        </header>
        {entry.replyTo && (
          <div className="relation">
            <EntryPreview id={entry.replyTo} reply />
          </div>
        )}
        <Blocks
          entry={entry}
          blocks={entry.blocks}
          assets={reading.assets}
          links={reading.links}
          space={space}
          render={
            editable && entry.author === me
              ? (block) => (
                  <Checklist
                    key={block.id + entry.version}
                    prose={block}
                    entry={entry}
                    reload={reload}
                  />
                )
              : undefined
          }
        />
      </Responses>
      {history && <Versions space={space} entry={entry} close={() => show(false)} />}
      {edit && me === entry.author && (
        <Composer
          frozen={!editable}
          space={space}
          me={me}
          edit={entry}
          refresh={reload}
          assets={reading.assets}
          post={entry.post}
          entries={[reading.opening, ...reading.replies].filter(
            (r) => !r.unavailable && r.seq < entry.seq,
          )}
          close={() => editing(false)}
          sent={() => {
            editing(false);
            reload();
          }}
        />
      )}
    </article>
  );
}

function useJumps(
  loaded: Reading | undefined,
  data: Reading | undefined,
  { target, view, cursor, filter }: PostPath,
  go: ReturnType<typeof usePostPath>["go"],
) {
  const pending = useRef<string | undefined>(undefined);
  function turn(page: string | undefined) {
    pending.current = page;
    go({ cursor: page, target: undefined });
  }
  useLayoutEffect(() => {
    if (!loaded || !pending.current || pending.current !== cursor) return;
    const start = loaded.replies[0]?.id;
    if (!start) return;
    const url = new URL(location.href);
    url.searchParams.set("target", start);
    history.replaceState(history.state, "", url);
    syncLocation();
    const first = document.getElementById(`entry-${start}`);
    if (!first) return;
    pending.current = undefined;
    first.focus({ preventScroll: true });
    first.scrollIntoView({ block: "start" });
  }, [loaded, cursor]);
  const last = useRef<string | undefined>(undefined);
  const destination = target ? `${view}:${target}` : undefined;
  // The opening must have the right height before restoring the reply's position,
  // both on a full page return and on Back between views in this document.
  const [fold, collapse] = useState(() => history.state?.openingFolded === true);
  useEffect(() => {
    const back = (event: PopStateEvent) => collapse(event.state?.openingFolded === true);
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  useLayoutEffect(() => {
    if (loaded && fold !== (history.state?.openingFolded === true))
      history.replaceState({ ...history.state, openingFolded: fold }, "");
  }, [fold, loaded]);
  useLayoutEffect(() => {
    if (loaded && restoreScroll()) last.current = destination;
  }, [loaded, destination]);
  useLayoutEffect(() => {
    if (!target) last.current = undefined;
    if (
      !loaded &&
      !filter &&
      view === "discussion" &&
      target &&
      last.current !== destination &&
      document.activeElement === document.body
    ) {
      document.getElementById(`entry-${target}`)?.focus({ preventScroll: true });
    }
    if (loaded && target && last.current !== destination && arrive(target))
      last.current = destination;
  }, [target, loaded, destination, filter, view]);
  function jump(id: string) {
    if (view === "discussion" && id === target && arrive(id)) return;
    if (data?.opening.id === id) collapse(false);
    go({ view: "discussion", target: id, cursor: undefined });
  }
  return { fold, collapse, jump, turn };
}

function useReadingSize(opening: string | undefined, folded: boolean) {
  const reading = useRef<HTMLElement>(null);
  const [long, setLong] = useState(false);
  const [overflows, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const section = reading.current;
    if (!section || !opening) return;
    const body = folded ? null : document.getElementById(`entry-${opening}`);
    // Exclude the footer itself, so revealing it cannot change this decision.
    const measure = () => {
      if (body) setLong(body.offsetHeight > 180);
      if (section) setOverflow(section.offsetHeight > window.innerHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    if (body) observer.observe(body);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [opening, folded]);
  return { reading, long: folded || long, overflows };
}

function Opening({
  space,
  me,
  data,
  reload,
  reply,
  fold,
  collapse,
}: {
  space: Summary;
  me: string;
  data: Reading;
  reload: () => void;
  reply: () => void;
  fold: boolean;
  collapse?: (next: boolean) => void;
}) {
  const { post, opening } = data;
  const editable = !space.archived && !post.locked;
  return (
    <>
      <div className="row post-head">
        <a href={spacePath(space.id)}>
          <Icon d="M10 3 5 8l5 5" />
          帖子
        </a>
        {!!post.pinned && <span className="pin">置顶</span>}
        <span className="end" />
        {collapse && !opening.unavailable && (
          <button
            className="fold-post"
            type="button"
            aria-expanded={!fold}
            onClick={() => collapse(!fold)}
          >
            {fold ? "展开主帖" : "收起主帖"}
          </button>
        )}
        {space.steward && (
          <Actions space={space} me={me} entry={opening} reading={data} govern reload={reload} />
        )}
        {editable && (
          <button className="primary" type="button" onClick={reply}>
            写回复
          </button>
        )}
      </div>
      {!editable && (
        <p className="frozen" role="status">
          {space.archived ? "空间已归档，只能阅读和下载。" : "帖子已锁定，暂时不能回复或编辑。"}
        </p>
      )}
      {opening.title && <h1>{opening.title}</h1>}
      {fold && !opening.title && !opening.unavailable && (
        <p className="subject">{opening.summary}</p>
      )}
      {(!fold || opening.unavailable) && (
        <Contribution
          entry={opening}
          reading={data}
          me={me}
          editable={editable}
          space={space}
          reload={reload}
        />
      )}
    </>
  );
}

export default function Reader({ space, id, me }: { space: Summary; id: string; me: string }) {
  const { path, go, search, editing } = usePostPath(
    `filter:${me}:${space.id}:${space.accessSince}:${id}:`,
  );
  const { view, filter } = path;
  const r = useReading(id, path, editing);
  const hasMedia =
    !!r.data && (Object.keys(r.data.assets).length > 0 || Object.keys(r.data.links).length > 0);
  useEffect(() => {
    if (hasMedia) preloadViewer();
  }, [hasMedia]);
  const { fold, collapse, jump, turn } = useJumps(r.loaded, r.data, path, go);
  const { reading, long, overflows } = useReadingSize(r.data?.opening.id, fold);
  const [reply, setReply] = useState<Entry | true | null>(null);
  const [sent, confirmSent] = useState<{ entry: string; after: number }>();
  if (r.update === null || (!r.data && r.error === "此内容不可用")) return <Unavailable />;
  if (!r.data)
    return r.error ? <ErrorText message={r.error} retry={r.reload} /> : <Loading layout="post" />;
  const data = r.data;
  if (data.post.space !== space.id) return <Unavailable />;
  const { post, opening, replies } = data;
  const editable = !space.archived && !post.locked;
  return (
    <ReadContext.Provider value={{ ...data, jump }}>
      <section className="reading" ref={reading}>
        <Opening
          space={space}
          me={me}
          data={data}
          reload={r.reload}
          reply={() => setReply(true)}
          fold={fold}
          collapse={long ? collapse : undefined}
        />
        <div className="tools row wrap">
          <Switch
            name="帖子视图"
            items={views}
            active={view}
            select={(nextView) => go({ view: nextView, cursor: undefined, target: undefined })}
          />
          <OptionMenu
            label="视图内排列"
            items={orderLabels}
            value={r.order}
            filter={(key) => view === "discussion" || key !== "grouped"}
            select={(choice) => {
              const clear = { target: undefined, cursor: undefined };
              if (view === "discussion") go({ ...clear, order: choice });
              else if (choice !== "grouped") go({ ...clear, [view]: choice });
            }}
          />
        </div>
        {r.update?.first && (
          <button className="cap cue" type="button" onClick={() => jump(r.update?.first ?? "")}>
            有 {r.update.count} 条新回复 · 点击查看
          </button>
        )}
        {data.previous && (
          <button
            type="button"
            className="link"
            disabled={!r.ready}
            onClick={() => turn(data.previous)}
          >
            上一页
          </button>
        )}
        <ErrorText message={r.error} retry={r.reload} />
        <ErrorText
          message={r.readError === r.through ? "未能同步阅读进度。" : ""}
          retry={() =>
            call("acknowledge", { post: id, through: data.through }).then(
              () => r.errorAt(0),
              () => r.errorAt(data.through),
            )
          }
        />
        {view === "discussion" && r.ready && !replies.length && !reply && !r.update?.first && (
          <p className="empty">还没有回复。</p>
        )}
        {view === "discussion" ? (
          replies.map((entry) => (
            <Contribution
              key={entry.id}
              entry={entry}
              reading={data}
              me={me}
              editable={editable}
              space={space}
              reload={r.reload}
              respond={editable ? setReply : undefined}
            />
          ))
        ) : (
          <Visuals
            reading={data}
            table={view === "table"}
            jump={jump}
            filter={editing ? undefined : filter}
            progress={r.progress}
            search={(value, input) => {
              if (view === "gallery")
                go({ view: "discussion", target: undefined, cursor: undefined });
              else search(value, input);
            }}
          />
        )}
      </section>
      <div className="row post-end">
        {data.next && (
          <button
            type="button"
            className="link"
            disabled={!r.ready}
            onClick={() => turn(data.next)}
          >
            下一页
          </button>
        )}
        {editable && !reply && overflows && (
          <button className="primary end" type="button" onClick={() => setReply(true)}>
            回复本帖
          </button>
        )}
      </div>
      {!reply &&
        sent &&
        view !== "discussion" &&
        data.through > sent.after &&
        !replies.some((row) => row.id === sent.entry) && (
          <button
            className="link"
            type="button"
            onClick={() => {
              jump(sent.entry);
              confirmSent(undefined);
            }}
          >
            查看刚发的回复
          </button>
        )}
      {reply && (
        <Composer
          photos={view !== "discussion"}
          frozen={!editable}
          space={space}
          me={me}
          key={reply === true ? "reply" : reply.id}
          post={id}
          entries={[opening, ...replies].filter((row) => !row.unavailable)}
          replyTo={reply === true ? undefined : reply}
          close={() => setReply(null)}
          sent={(_, entry) => {
            setReply(null);
            if (view === "discussion") jump(entry);
            else {
              confirmSent({ entry, after: data.through });
              r.reload();
            }
          }}
        />
      )}
    </ReadContext.Provider>
  );
}
