import { useEffect, useRef, useState } from "react";
import { call, useTask } from "./api.ts";
import { Dialog, ErrorText, Popover, Switch } from "./Controls.tsx";
import { glideHandlers } from "./motion.ts";
import { onDemand, Page } from "./Page.tsx";
import { NewPost, PostList } from "./PostList.tsx";
import { navigate, useLocation } from "./router.ts";
import { type Summary, spacePath } from "./scope.ts";
import { refreshHome, useReturnScroll } from "./session.ts";

export function SpaceIcon({ space }: { space?: Summary }) {
  const name = !space ? "all" : space.commons ? "commons" : space.private ? "private" : "open";
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d={
          name === "private"
            ? "M3 7h10v8H3zM5 7V5a3 3 0 0 1 6 0v2"
            : name === "open"
              ? "M2 2h12v12H2zM6 2v12"
              : name === "commons"
                ? "M1 8 8 2l7 6M3 6v8h10V6"
                : "M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z"
        }
      />
    </svg>
  );
}

function Create({ close, refresh }: { close: () => void; refresh: () => Promise<unknown> }) {
  const task = useTask();
  const [restricted, setRestricted] = useState(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  return (
    <Dialog title="创建空间" close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          task.run(async () => {
            const space = await call("createSpace", {
              name: String(data.get("name")),
              description: String(data.get("description")),
              private: restricted,
            });
            const latest = await refresh();
            if (!alive.current) return;
            if (latest) {
              close();
              navigate(spacePath(space.id), { transition: "drill-in" });
              return;
            }
            location.assign(spacePath(space.id));
          });
        }}
      >
        <label>
          空间名称
          <input name="name" required maxLength={56} />
        </label>
        <label>
          简介 <small>选填</small>
          <textarea name="description" maxLength={280} rows={2} />
        </label>
        <fieldset>
          <legend>可见范围</legend>
          <div className="row">
            <label className="choice">
              <input
                type="radio"
                name="visibility"
                checked={!restricted}
                onChange={() => setRestricted(false)}
              />
              全员可见
            </label>
            <label className="choice">
              <input
                type="radio"
                name="visibility"
                checked={restricted}
                onChange={() => setRestricted(true)}
              />
              私密
            </label>
          </div>
          {restricted && (
            <p className="muted">只有加入空间的成员可以查看。私密空间不能改为全员可见。</p>
          )}
        </fieldset>
        <ErrorText message={task.error} />
        <div className="row">
          <button className="end" type="button" onClick={close}>
            取消
          </button>
          <button type="submit" className="primary" disabled={task.busy}>
            创建
          </button>
        </div>
      </form>
    </Dialog>
  );
}

type Update = (space: Summary) => void;

export function Follow({ space, update }: { space: Summary; update: Update }) {
  const task = useTask();
  if (space.commons || space.private || space.archived) return null;
  function follow() {
    task.run(async () => {
      const following = !space.following;
      update({ ...space, following });
      try {
        await call("follow", { id: space.id, following });
        update({ ...space, following });
      } catch (error) {
        const current = await refreshHome().catch(() => undefined);
        const latest = current?.spaces.find((row) => row.id === space.id);
        update(latest ?? space);
        if (latest?.following !== following) throw error;
        window.dispatchEvent(new Event("hq-attention"));
      } finally {
        window.dispatchEvent(new Event("hq-space-change"));
      }
    });
  }
  return (
    <div className="row wrap">
      <button
        type="button"
        className="link"
        aria-pressed={space.following}
        disabled={task.busy}
        onClick={follow}
      >
        {space.following ? "取消关注" : "关注"}
      </button>
      <ErrorText message={task.error} retry={follow} />
    </div>
  );
}

export function Spaces({
  spaces,
  update,
  refresh,
}: {
  spaces: Summary[];
  update: Update;
  refresh: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const glide = glideHandlers("a.row-hit");
  useReturnScroll(true);
  return (
    <section className="stack space-index">
      <div className="row">
        <h2>全部空间</h2>
        <button className="primary end" type="button" onClick={() => setOpen(true)}>
          创建空间
        </button>
      </div>
      {[false, true].map((archive) => {
        const group = spaces.filter((s) => !!s.archived === archive);
        return group.length ? (
          <div key={String(archive)} className="glide-y space-group" {...glide}>
            {archive && <h3>已归档</h3>}
            {group.map((space) => (
              <div className="list-row row" key={space.id}>
                <a className="grow row-hit" href={spacePath(space.id)}>
                  <SpaceIcon space={space} />
                  <div>
                    <strong>{space.name}</strong>
                    {space.private && <small>私密</small>}
                    {space.description && <p>{space.description}</p>}
                  </div>
                </a>
                <Follow space={space} update={update} />
              </div>
            ))}
          </div>
        ) : null;
      })}
      {open && <Create close={() => setOpen(false)} refresh={refresh} />}
    </section>
  );
}

const drive = onDemand(() => import("./Drive.tsx"), "files");
const management = onDemand(() => import("./Management.tsx"), "settings");
const readerPage = onDemand(() => import("./Reader.tsx"), "post", "帖子");
const sorts = { activity: "最近活跃", created: "最新发布" };
const modes = { posts: "帖子", drive: "网盘", manage: "管理" };

function parseTab(search: string): keyof typeof modes {
  const value = new URLSearchParams(search).get("tab");
  return value === "manage" || value === "drive" ? value : "posts";
}
function parseOrder(search: string): keyof typeof sorts {
  return new URLSearchParams(search).get("sort") === "created" ? "created" : "activity";
}

export function SpacePage({
  space,
  update,
  me,
  reader: Reader,
}: {
  space: Summary;
  update: Update;
  me: string;
  reader?: typeof import("./Reader.tsx").default;
}) {
  const loc = useLocation();
  const query = new URLSearchParams(loc.search);
  const tab = parseTab(loc.search);
  const urlSort = parseOrder(loc.search);
  const [savedSort, setSavedSort] = useState<keyof typeof sorts>(urlSort);
  const sort = tab === "posts" ? urlSort : savedSort;
  const post = query.get("post");

  function order(key: keyof typeof sorts) {
    setSavedSort(key);
    const url = new URL(location.href);
    if (key === "activity") url.searchParams.delete("sort");
    else url.searchParams.set("sort", key);
    navigate(url.pathname + url.search, {
      replace: true,
      transition: "none",
      preserveScroll: true,
    });
  }
  function select(next: keyof typeof modes) {
    if (tab === next) return;
    if (tab === "posts") setSavedSort(urlSort);
    const target =
      spacePath(space.id) +
      (next === "posts" ? (savedSort === "activity" ? "" : `?sort=${savedSort}`) : `?tab=${next}`);
    navigate(target, { transition: "lateral", preserveScroll: true });
  }
  if (post) {
    if (Reader) return <Reader key={post} space={space} id={post} me={me} />;
    return <Page key={post} source={readerPage} params={{ space, id: post, me }} />;
  }
  return (
    <section className="space">
      <div className="space-title row wrap">
        <h2>{space.name}</h2>
        <small>{space.private ? "私密" : "全员可见"}</small>
        {space.archived && <strong className="cap">已归档</strong>}
        <Follow space={space} update={update} />
        {tab === "posts" && <NewPost space={space} me={me} />}
      </div>
      <div className="tools row wrap">
        <Switch name="空间" items={modes} active={tab} select={select} />
        {tab === "posts" && (
          <div className="end order">
            <Popover label="帖子排列" caption={sorts[sort]}>
              {(Object.keys(sorts) as (keyof typeof sorts)[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === sort}
                  onClick={(e) => {
                    e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                    order(key);
                  }}
                >
                  {sorts[key]}
                </button>
              ))}
            </Popover>
          </div>
        )}
      </div>
      {tab === "posts" && <PostList space={space} order={sort} />}
      {tab === "drive" && <Page source={drive} params={{ space, me }} />}
      {tab === "manage" && (
        <Page
          key={`${space.steward}:${space.archived}`}
          source={management}
          params={{ space, me, update }}
        />
      )}
    </section>
  );
}
