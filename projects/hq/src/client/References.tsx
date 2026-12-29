import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Reference } from "../content.ts";
import type { Calls } from "../http.ts";
import type { DriveItem } from "../records.ts";
import { call, HttpError, NetworkError, useLoad } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { Glyph } from "./Folders.tsx";
import { VisibleSpaces } from "./scope.ts";

export function pointer(item: DriveItem): Reference {
  return {
    id: crypto.randomUUID(),
    type: "reference",
    schemaVersion: 1,
    data: { kind: item.kind, target: item.id },
  };
}

export function Browse({
  current,
  choose,
  close,
}: {
  current: string;
  choose: (b: Reference) => void;
  close: () => void;
}) {
  const spaces = useContext(VisibleSpaces);
  const [space, change] = useState(current);
  const [parent, open] = useState<string>();
  const list = useLoad("drive", { space, parent });
  return (
    <Dialog title="插入网盘链接" close={close}>
      <div className="stack">
        <label>
          所在空间
          <select
            value={space}
            onChange={(e) => {
              change(e.target.value);
              open(undefined);
            }}
          >
            {spaces.map((room) => (
              <option key={room.id} value={room.id}>
                {room.name}
                {room.private ? "（私密）" : ""}
                {room.archived ? "（已归档）" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="row wrap">
          <button className="link" type="button" onClick={() => open(undefined)}>
            网盘首页
          </button>
          {list.data?.path.map((p) => (
            <button type="button" key={p.id} onClick={() => open(p.id)}>
              {p.name}
            </button>
          ))}
        </div>
        <ErrorText message={list.error} retry={list.reload} />
        <div className="picker">
          {list.data?.items.map((item) => (
            <div className="row list-row" key={item.id}>
              <Glyph folder={item.kind === "folder"} image={item.mime?.startsWith("image/")} />
              {item.kind === "folder" ? (
                <button className="grow" type="button" onClick={() => open(item.id)}>
                  {item.name}
                </button>
              ) : (
                <span className="grow">{item.name}</span>
              )}
              <button
                type="button"
                className="link compact"
                aria-label={`插入${item.name}`}
                onClick={() => choose(pointer(item))}
              >
                插入
              </button>
            </div>
          ))}
          {list.data && !list.data.items.length && (
            <p className="muted">这里没有文件，请换个位置。</p>
          )}
        </div>
        <button type="button" className="end" onClick={close}>
          取消
        </button>
      </div>
    </Dialog>
  );
}

export type ResolvedLinks = Record<string, DriveItem>;

export function useDriveLinks(ids: string[]) {
  const key = JSON.stringify(ids);
  const [loaded, show] = useState<{ key: string; items: ResolvedLinks }>();
  const [error, fail] = useState("");
  const revision = useRef(0);
  const verified = useRef<ResolvedLinks | undefined>(undefined);
  // Copying and foreground refreshes can race. Only the latest read can disclose a name.
  const resolve = useCallback(
    async (destination?: Calls["links"]["input"]["destination"]) => {
      const current = ++revision.current;
      verified.current = {};
      const targets: string[] = JSON.parse(key);
      try {
        const items =
          targets.length || destination ? await call("links", { ids: targets, destination }) : {};
        if (current !== revision.current) return destination ? verified.current : undefined;
        verified.current = items;
        show({ key, items });
        fail("");
        return items;
      } catch (e) {
        if (destination && e instanceof HttpError && e.status === 404) throw e;
        if (current !== revision.current) return;
        show({ key, items: {} });
        fail((e as Error).message);
        if (e instanceof NetworkError || (e instanceof HttpError && e.status >= 500)) return {};
      }
    },
    [key],
  );
  const refresh = useCallback(() => resolve(), [resolve]);
  const active = ids.length > 0;
  useEffect(() => {
    void refresh();
    if (active) window.addEventListener("hq-refresh", refresh);
    return () => {
      revision.current++;
      verified.current = undefined;
      window.removeEventListener("hq-refresh", refresh);
    };
  }, [active, refresh]);
  return { items: loaded?.key === key ? loaded.items : undefined, error, refresh, resolve };
}

export function Link({
  part,
  current,
  items,
  remove,
}: {
  part: Reference;
  current: string;
  items?: ResolvedLinks;
  remove?: () => void;
}) {
  const resolved = items?.[part.data.target];
  const space = useContext(VisibleSpaces).find((row) => row.id === resolved?.space);
  const item = space && resolved;
  const source = space && space.id !== current ? space : undefined;
  return (
    <span className="chip row">
      {item && <Glyph folder={item.kind === "folder"} image={item.mime?.startsWith("image/")} />}
      <span>
        <span>{item?.name ?? (items ? "此内容不可用" : "正在读取")}</span>
        {source && (
          <small>
            {source.name} · {source.private ? "仅该空间成员可见" : "全员可见"}
          </small>
        )}
      </span>
      {remove && (
        <button
          aria-label={`移除链接${item?.name ?? ""}${source ? `，来自${source.name}` : ""}`}
          type="button"
          onClick={remove}
        >
          移除
        </button>
      )}
    </span>
  );
}
