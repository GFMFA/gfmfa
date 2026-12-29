import { useEffect, useState } from "react";
import type { Calls } from "../http.ts";
import { reference } from "../projections.ts";
import type { Order } from "../reading.ts";
import { call, HttpError } from "./api.ts";
import { Popover } from "./Controls.tsx";
import { forgetPost } from "./session.ts";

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
};
function here(): Path {
  const query = new URLSearchParams(location.search);
  const order = query.get("order");
  const view = query.get("view");
  return {
    view: view === "gallery" || view === "table" ? view : "discussion",
    gallery: query.get("gallery") === "newest" ? "newest" : "oldest",
    table: query.get("table") === "newest" ? "newest" : "oldest",
    order: order === "newest" || order === "grouped" ? order : "oldest",
    cursor: query.get("cursor") || undefined,
    target: query.get("target") || undefined,
  };
}

export function usePostPath() {
  const [path, setPath] = useState(here);
  useEffect(() => {
    const back = () => setPath(here());
    addEventListener("popstate", back);
    return () => removeEventListener("popstate", back);
  }, []);
  function go(changes: Partial<Path>) {
    const url = new URL(location.href);
    for (const [key, value] of Object.entries(changes)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    history.pushState(null, "", url);
    setPath(here());
  }
  return { path, go };
}

const labels = { oldest: "最早在前", newest: "最新在前", grouped: "按回复关系分组" };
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

export function useUpdate(
  loaded: Calls["readPost"]["output"] | undefined,
  query: Calls["readPost"]["input"],
) {
  const encoded = JSON.stringify(query);
  const [update, set] = useState<Calls["changes"]["output"] | null>();
  useEffect(() => {
    let live = true;
    set(undefined);
    let reading: Calls["readPost"]["output"] | undefined;
    function refresh() {
      if (!loaded) return;
      const post = loaded.post;
      const current = reading ?? loaded;
      const versions = Object.fromEntries(
        [current.opening, ...current.replies].flatMap((row) =>
          row.blocks
            .filter(reference)
            .map((block) => [block.data.target, current.links[block.data.target]?.version ?? 0]),
        ),
      );
      call("changes", {
        ...JSON.parse(encoded),
        after: post.last,
        through: current.through,
        versions,
      })
        .then((result) => {
          if (!live) return;
          reading = result.reading ?? reading;
          set({ ...result, reading });
        })
        .catch((error) => {
          if (!live) return;
          if (error instanceof HttpError && error.status === 404) {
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
  }, [loaded, encoded]);
  return update;
}
