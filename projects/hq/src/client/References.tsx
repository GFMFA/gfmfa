import { useContext, useState } from "react";
import type { Reference } from "../content.ts";
import type { DriveItem } from "../records.ts";
import { useLoad } from "./api.ts";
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
              <Glyph folder={item.kind === "folder"} />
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

export function Links({
  links,
  current,
  remove,
}: {
  links: Reference[];
  current: string;
  remove?: (id: string) => void;
}) {
  const { data, error, reload } = useLoad("links", { ids: links.map((b) => b.data.target) });
  return (
    <>
      <ErrorText message={error} retry={reload} />
      <div className="row wrap">
        {links.map((b) => {
          const item = data?.[b.data.target];
          return (
            <span className="chip row" key={b.id}>
              <Glyph folder={b.data.kind === "folder"} />
              <span>{item?.name ?? (data ? "此内容不可用" : "正在读取")}</span>
              {remove && (
                <button
                  aria-label={`移除链接${item?.name ?? ""}`}
                  type="button"
                  onClick={() => remove(b.id)}
                >
                  ×
                </button>
              )}
            </span>
          );
        })}
      </div>
      {data && Object.values(data).some((item) => item.space !== current) && (
        <small>链接不会授予访问权限。只有能查看原件的成员才能打开。</small>
      )}
    </>
  );
}
