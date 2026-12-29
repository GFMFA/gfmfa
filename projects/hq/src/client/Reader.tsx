import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Calls } from "../http.ts";
import type { Entry } from "../records.ts";
import { Actions } from "./Actions.tsx";
import { call } from "./api.ts";
import { Blocks } from "./Blocks.tsx";
import { ErrorText, Loading, Switch, Unavailable } from "./Controls.tsx";
import { EntryPreview, ReadContext } from "./Inline.tsx";
import { arrive, OrderMenu, usePostPage, usePostPath, views } from "./Navigation.tsx";
import { Composer } from "./Page.tsx";
import { Byline } from "./Profiles.tsx";
import { ReactionPicker, Responses } from "./Responses.tsx";
import { syncLocation } from "./router.ts";
import { type Summary, spacePath } from "./scope.ts";
import { restoreScroll } from "./session.ts";
import { stamp } from "./stamp.ts";
import { Checklist, Versions } from "./Versions.tsx";
import Visuals from "./Visuals.tsx";

type Reading = Calls["readPost"]["output"];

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
  const authoring = editable && entry.author === me;
  if (entry.unavailable)
    return (
      <article className="muted" tabIndex={-1} id={`entry-${entry.id}`}>
        #{entry.seq} · 此内容不可用
      </article>
    );
  const author = reading.bylines[entry.author];
  return (
    <article
      tabIndex={-1}
      id={`entry-${entry.id}`}
      className={
        entry.seq === 1
          ? "opening"
          : "group" in entry && entry.group !== entry.seq
            ? "reply child"
            : "reply"
      }
    >
      <Responses entry={entry} reading={reading} me={me} disabled={!editable}>
        <header className="row meta">
          <div className="row signature wrap">
            <Byline id={entry.author} author={author} />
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
            authoring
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
  { target, view, cursor, filter }: ReturnType<typeof usePostPath>["path"],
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
    // A filtered result can already contain the target, but not its neighbors.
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
    function measure() {
      if (body) setLong(body.offsetHeight > 180);
      if (section) setOverflow(section.offsetHeight > window.innerHeight);
    }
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
  fold: boolean;
  collapse?: (next: boolean) => void;
  space: Summary;
  me: string;
  data: Reading;
  reload: () => void;
  reply: () => void;
}) {
  const { post, opening } = data;
  const editable = !space.archived && !post.locked;
  return (
    <>
      <div className="row post-head">
        <a href={spacePath(space.id)}>
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M10 3 5 8l5 5" />
          </svg>
          帖子
        </a>
        {!!post.pinned && <span className="pin">置顶</span>}
        <span className="end" />
        {collapse && !opening.unavailable ? (
          <button
            className="fold-post"
            type="button"
            aria-expanded={!fold}
            onClick={() => collapse(!fold)}
          >
            {fold ? "展开主帖" : "收起主帖"}
          </button>
        ) : null}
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

function useReading(id: string, path: ReturnType<typeof usePostPath>["path"]) {
  const { view, target, cursor, filter } = path;
  const order = view === "discussion" ? path.order : path[view];
  const query = { id, order, target, cursor, view, filter: view === "table" ? filter : undefined };
  const { data: loaded, ready, error, reload, update } = usePostPage(query);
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
  const progress = ready ? "" : error ? "未更新" : "正在更新…";
  return {
    data,
    order,
    update,
    loaded: ready ? loaded : undefined,
    ready,
    progress,
    readError,
    errorAt,
    through,
    error,
    reload,
  };
}

export default function Reader({ space, id, me }: { space: Summary; id: string; me: string }) {
  const { path, go, search } = usePostPath(`filter:${me}:${space.id}:${space.accessSince}:${id}:`);
  const { view, filter } = path;
  const {
    data,
    order,
    update,
    loaded,
    ready,
    progress,
    readError,
    errorAt,
    through,
    error,
    reload,
  } = useReading(id, path);
  const { fold, collapse, jump, turn } = useJumps(loaded, data, path, go);
  const { reading, long, overflows } = useReadingSize(data?.opening.id, fold);
  const [reply, setReply] = useState<Entry | true | null>(null);
  const [sent, confirmSent] = useState<{ entry: string; after: number }>();
  if (update === null || (!data && error === "此内容不可用")) return <Unavailable />;
  if (!data)
    return error ? <ErrorText message={error} retry={reload} /> : <Loading layout="post" />;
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
          reload={reload}
          reply={() => setReply(true)}
          fold={fold}
          collapse={long ? collapse : undefined}
        />
        <div className="tools row wrap">
          <Switch
            name="帖子视图"
            items={views}
            active={view}
            select={(view) => go({ view, cursor: undefined, target: undefined })}
          />
          <OrderMenu
            value={order}
            group={view === "discussion"}
            select={(choice) => {
              const clear = { target: undefined, cursor: undefined };
              if (view === "discussion") go({ ...clear, order: choice });
              else if (choice !== "grouped") go({ ...clear, [view]: choice });
            }}
          />
        </div>
        {update?.first && (
          <button className="cap cue" type="button" onClick={() => jump(update.first ?? "")}>
            有 {update.count} 条新回复 · 点击查看
          </button>
        )}
        {data.previous && (
          <button
            type="button"
            className="link"
            disabled={!ready}
            onClick={() => turn(data.previous)}
          >
            上一页
          </button>
        )}
        <ErrorText message={error} retry={reload} />
        <ErrorText
          message={readError === through ? "未能同步阅读进度。" : ""}
          retry={() =>
            call("acknowledge", { post: id, through: data.through }).then(
              () => errorAt(0),
              () => errorAt(data.through),
            )
          }
        />
        {view === "discussion" && ready && !replies.length && !reply && !update?.first && (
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
              reload={reload}
              respond={editable ? setReply : undefined}
            />
          ))
        ) : (
          <Visuals
            reading={data}
            table={view === "table"}
            jump={jump}
            filter={filter}
            progress={progress}
            search={(value) => {
              if (view === "gallery")
                go({ view: "discussion", target: undefined, cursor: undefined });
              else search(value);
            }}
          />
        )}
      </section>
      <div className="row post-end">
        {data.next && (
          <button type="button" className="link" disabled={!ready} onClick={() => turn(data.next)}>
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
          entries={[opening, ...replies].filter((r) => !r.unavailable)}
          replyTo={reply === true ? undefined : reply}
          close={() => setReply(null)}
          sent={(_, entry) => {
            setReply(null);
            if (view === "discussion") jump(entry);
            else {
              confirmSent({ entry, after: data.through });
              reload();
            }
          }}
        />
      )}
    </ReadContext.Provider>
  );
}
