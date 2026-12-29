import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Calls } from "../http.ts";
import type { Entry } from "../records.ts";
import { Actions } from "./Actions.tsx";
import { call, useLoad } from "./api.ts";
import { Blocks } from "./Blocks.tsx";
import { ErrorText, Loading, Switch } from "./Controls.tsx";
import { ReadContext } from "./Inline.tsx";
import { arrive, OrderMenu, usePostPath, useUpdate, views } from "./Navigation.tsx";
import { stamp } from "./PostList.tsx";
import { Byline } from "./Profiles.tsx";
import { ReactionPicker, Responses } from "./Responses.tsx";
import { type Summary, spacePath } from "./scope.ts";
import { Checklist, Versions } from "./Versions.tsx";
import Visuals from "./Visuals.tsx";

const Composer = lazy(() => import("./Composer.tsx"));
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
  const target = entry.replyTo ? reading.targets[entry.replyTo] : undefined;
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
          <Byline id={entry.author} author={author} />
          <span className="cap sequence">#{entry.seq}</span>
          <time className="time" dateTime={new Date(entry.created).toISOString()}>
            {stamp(entry.created)}
          </time>
          {entry.version > 1 && (
            <button type="button" onClick={() => show(true)}>
              已编辑
            </button>
          )}
          <span className="end" />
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
        </header>
        {entry.replyTo && (
          <p className="relation">{target ? `回复 #${target.seq}` : "回复 此内容不可用"}</p>
        )}
        <Blocks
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
        <Suspense>
          <Composer
            frozen={!editable}
            space={space}
            me={me}
            edit={entry}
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
        </Suspense>
      )}
    </article>
  );
}

function useJumps(
  loaded: Reading | undefined,
  data: Reading | undefined,
  target: string | undefined,
  go: ReturnType<typeof usePostPath>["go"],
) {
  const last = useRef<string | undefined>(undefined);
  const [fold, collapse] = useState(false);
  useLayoutEffect(() => {
    const y = history.state?.readingY;
    if (!loaded || !Number.isFinite(y)) return;
    if (target) last.current = target;
    window.scrollTo({ top: y, behavior: "instant" });
    history.replaceState(null, "");
  }, [loaded, target]);
  useEffect(() => {
    if (!target) last.current = undefined;
    if (data && target && last.current !== target && arrive(target)) last.current = target;
  }, [target, data]);
  function jump(id: string) {
    if (id === target && arrive(id)) return;
    if (data?.opening.id === id) collapse(false);
    go({ view: "discussion", target: id, cursor: undefined });
  }
  return { fold, collapse, jump };
}
function PostHead({
  space,
  me,
  data,
  reload,
  reply,
}: {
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
      {" "}
      <div className="row post-head">
        <a href={spacePath(space.id)}>{space.name}</a>/<a href={spacePath(space.id)}>帖子</a>
        {!!post.pinned && <span className="pin">置顶</span>}
        <span className="end" />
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
    </>
  );
}

function useReading(id: string, query: Calls["readPost"]["input"]) {
  const { data: loaded, error, reload } = useLoad("readPost", query);
  const update = useUpdate(loaded, query);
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
  return { data, update, loaded, readError, errorAt, through, error, reload };
}

export default function Reader({ space, id, me }: { space: Summary; id: string; me: string }) {
  const { path, go } = usePostPath();
  const { view, target, cursor } = path;
  const order = view === "discussion" ? path.order : path[view];
  const [filter, search] = useState("");
  const query = { id, order, target, cursor, view, filter: view === "table" ? filter : undefined };
  const { data, update, loaded, readError, errorAt, through, error, reload } = useReading(
    id,
    query,
  );
  const { fold, collapse, jump } = useJumps(loaded, data, target, go);
  const [reply, setReply] = useState<Entry | true | null>(null);
  if (update === null || (!data && error === "此内容不可用")) return <h2>此内容不可用</h2>;
  if (!data) return error ? <ErrorText message={error} retry={reload} /> : <Loading post />;
  if (data.post.space !== space.id) return <h2>此内容不可用</h2>;
  const { post, opening, replies } = data;
  const editable = !space.archived && !post.locked;
  return (
    <ReadContext.Provider value={{ ...data, jump }}>
      <section className="reading">
        <PostHead space={space} me={me} data={data} reload={reload} reply={() => setReply(true)} />
        {opening.title && <h1>{opening.title}</h1>}
        {!fold && (
          <Contribution
            entry={opening}
            reading={data}
            me={me}
            editable={editable}
            space={space}
            reload={reload}
          />
        )}
        <div className="tools row wrap">
          <Switch
            name="帖子视图"
            items={views}
            active={view}
            select={(view) => go({ view, cursor: undefined, target: undefined })}
          />
          {opening.blocks.length > 1 || opening.summary.length >= 100 ? (
            <button type="button" onClick={() => collapse(!fold)}>
              {fold ? "展开主帖" : "收起主帖"}
            </button>
          ) : null}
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
            onClick={() => go({ cursor: data.previous, target: undefined })}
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
            search={(value) => {
              if (view === "gallery")
                go({ view: "discussion", target: undefined, cursor: undefined });
              else {
                search(value);
                if (cursor) go({ cursor: undefined });
              }
            }}
          />
        )}
        {data.next && (
          <button
            type="button"
            className="link"
            onClick={() => go({ cursor: data.next, target: undefined })}
          >
            下一页
          </button>
        )}
        {reply && (
          <Suspense>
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
              sent={() => {
                setReply(null);
                reload();
              }}
            />
          </Suspense>
        )}
      </section>
    </ReadContext.Provider>
  );
}
