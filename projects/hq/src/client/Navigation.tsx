import { useCallback, useEffect, useRef, useState } from "react";
import type { Calls } from "../http.ts";
import type { Order } from "../reading.ts";
import { call, HttpError, useLoad } from "./api.ts";
import { Popover } from "./Controls.tsx";
import { subscribeLocation, syncLocation } from "./router.ts";
import { deviceStorage, forgetPost, saveScroll } from "./session.ts";

export function arrive(id: string) {
  const article = document.getElementById(`entry-${id}`);
  if (!article) return false;
  article.focus({ preventScroll: true });
  article.scrollIntoView({ block: "center" });
  article.classList.add("arrival");
  window.setTimeout(() => article.classList.remove("arrival"), 900);
  return true;
}

export const views = { discussion: "讨论", gallery: "画廊", table: "表格" };
type Path = {
  order: Order;
  view: keyof typeof views;
  gallery: "oldest" | "newest";
  table: "oldest" | "newest";
  target?: string;
  cursor?: string;
  filter: string;
};
function here(scope: string): Path {
  const query = new URLSearchParams(location.search);
  const order = query.get("order");
  const view = query.get("view");
  const key = history.state?.pageKey;
  const cursor = key
    ? (deviceStorage(() => sessionStorage.getItem(`${scope}${key}:cursor`)) ?? undefined)
    : undefined;
  return {
    filter: key ? (deviceStorage(() => sessionStorage.getItem(scope + key)) ?? "") : "",
    view: view === "gallery" || view === "table" ? view : "discussion",
    gallery: query.get("gallery") === "newest" ? "newest" : "oldest",
    table: query.get("table") === "newest" ? "newest" : "oldest",
    order: order === "newest" || order === "grouped" ? order : "oldest",
    cursor,
    target: cursor ? undefined : query.get("target") || undefined,
  };
}

export function usePostPath(scope: string) {
  const [path, setPath] = useState(() => here(scope));
  useEffect(() => {
    const sync = () => setPath(here(scope));
    addEventListener("popstate", sync);
    const unsubscribe = subscribeLocation(sync);
    return () => {
      removeEventListener("popstate", sync);
      unsubscribe();
    };
  }, [scope]);
  function search(filter: string) {
    const url = new URL(location.href);
    url.searchParams.delete("target");
    url.searchParams.delete("cursor");
    const pageKey = path.cursor
      ? crypto.randomUUID()
      : (history.state?.pageKey ?? crypto.randomUUID());
    deviceStorage(() => sessionStorage.setItem(scope + pageKey, filter));
    if (path.cursor) history.pushState({ pageKey }, "", url);
    else history.replaceState({ pageKey }, "", url);
    syncLocation();
    setPath({ ...path, filter, target: undefined, cursor: undefined });
  }
  function go(changes: Partial<Omit<Path, "filter">>) {
    const url = new URL(location.href);
    const { cursor, ...query } = changes;
    for (const [key, value] of Object.entries(query)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    // Cursors are reader-specific. Put only a shareable target in the address.
    const pageKey = crypto.randomUUID();
    deviceStorage(() => {
      if (path.filter) sessionStorage.setItem(scope + pageKey, path.filter);
      if (cursor) sessionStorage.setItem(`${scope}${pageKey}:cursor`, cursor);
    });
    saveScroll();
    history.pushState({ pageKey }, "", url);
    syncLocation();
    setPath({ ...path, ...changes });
  }
  return { path, go, search };
}

const labels = { oldest: "最早在前", newest: "最新在前", grouped: "按回复分组" };
export function OrderMenu({
  value,
  select,
  group = true,
}: {
  group?: boolean;
  value: Order;
  select: (order: Order) => void;
}) {
  return (
    <div className="end order">
      <Popover label="视图内排列" caption={labels[value]}>
        {(Object.keys(labels) as Order[])
          .filter((key) => group || key !== "grouped")
          .map((order) => (
            <button
              key={order}
              type="button"
              aria-pressed={value === order}
              onClick={(e) => {
                e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                select(order);
              }}
            >
              {labels[order]}
            </button>
          ))}
      </Popover>
    </div>
  );
}

export function usePostPage(query: Calls["readPost"]["input"]) {
  // A foreground correction can overtake a pending sort or page request.
  const corrected = useRef(0);
  const currentPage = useCallback(
    (page: Calls["readPost"]["output"]) => page.through >= corrected.current,
    [],
  );
  const page = useLoad("readPost", query, currentPage);
  const loaded = page.data;
  const encoded = JSON.stringify(page.applied ?? query);
  const [update, set] = useState<Calls["changes"]["output"] | null>();
  const denied = update === null;
  useEffect(() => {
    // Once access ends, a response from a pending view change cannot reopen this Post.
    if (denied) return;
    let live = true;
    let revision = 0;
    set(undefined);
    let reading: Calls["readPost"]["output"] | undefined;
    function refresh() {
      if (!live || !loaded) return;
      const request = ++revision;
      const post = loaded.post;
      const current = reading ?? loaded;
      call("changes", {
        ...JSON.parse(encoded),
        after: post.last,
        through: current.through,
        versions: current.linkVersions,
      })
        .then((result) => {
          if (!live || request !== revision) return;
          corrected.current = result.through;
          reading = result.reading ?? reading;
          set({ ...result, reading });
        })
        .catch((error) => {
          if (!live) return;
          if (error instanceof HttpError && error.status === 404) {
            live = false;
            set(null);
            forgetPost(post.id);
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
  return { ...page, update };
}
