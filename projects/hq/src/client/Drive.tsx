import { useLayoutEffect, useRef, useState } from "react";
import type { Asset } from "../handles.ts";
import type { DriveItem } from "../records.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, Dialog, ErrorText, Loading, MoreIcon, Popover, Switch } from "./Controls.tsx";
import { Copy } from "./Copy.tsx";
import { DriveUploads } from "./DriveUploads.tsx";
import { Folders, Glyph } from "./Folders.tsx";
import { fileSize } from "./file-size.ts";
import { Inspect } from "./Inspect.tsx";
import { glideHandlers } from "./motion.ts";
import { NewPostDialog } from "./PostList.tsx";
import { navigate, useLocation } from "./router.ts";
import type { Summary } from "./scope.ts";
import { restoreScroll } from "./session.ts";
import { driveFile, Thumb } from "./Viewer.tsx";
import "./drive.css";

const layouts = { list: "列表", grid: "网格" };
const layoutIcons = {
  list: "M2 4h2m2 0h10M2 9h2m2 0h10M2 14h2m2 0h10",
  grid: "M2 2h5v5H2zM11 2h5v5h-5zM2 11h5v5H2zM11 11h5v5h-5z",
};
type Layout = keyof typeof layouts;

function changeNotice(original: DriveItem, current: DriveItem) {
  if (original.version === current.version) return;
  if (original.parent !== current.parent) return "位置已更改。请取消后核对新位置。";
  if (original.name !== current.name) return `名称已改为“${current.name}”。请取消后再试。`;
  return "内容已更新。请取消后再试。";
}

function Name({
  item,
  blocked,
  space,
  parent,
  close,
  done,
}: {
  item?: DriveItem;
  blocked?: string;
  space: string;
  parent?: string;
  close: () => void;
  done: () => void;
}) {
  const task = useTask();
  return (
    <Dialog title={item ? "重命名" : "新建文件夹"} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get("name")).trim();
          task.run(async () => {
            if (item) await call("organize", { id: item.id, name, version: item.version, parent });
            else await call("folder", { space, parent, name });
            done();
          });
        }}
      >
        <label>
          {item ? "新名称" : "文件夹名称"}
          <input name="name" required maxLength={240} defaultValue={item?.name} />
        </label>
        <ErrorText message={blocked || task.error} />
        <div className="row">
          <button type="button" className="end" onClick={close}>
            取消
          </button>
          <button type="submit" className="primary" disabled={task.busy || !!blocked}>
            {item ? "保存" : "创建"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Move({
  item,
  blocked,
  done,
  close,
}: {
  item: DriveItem;
  blocked?: string;
  done: () => void;
  close: () => void;
}) {
  const [parent, open] = useState(item.parent);
  const task = useTask();
  return (
    <Dialog title={`移动 · ${item.name}`} close={close}>
      <div className="stack">
        <Folders key={parent} parent={parent} open={open} space={item.space} omit={item.id} />
        <ErrorText message={blocked || task.error} />
        <div className="row">
          <button type="button" className="end" onClick={close}>
            取消
          </button>
          <button
            type="button"
            disabled={task.busy || !!blocked || item.parent === parent}
            className="primary"
            onClick={() =>
              task.run(async () => {
                await call("organize", {
                  id: item.id,
                  name: item.name,
                  version: item.version,
                  parent,
                });
                done();
              })
            }
          >
            移到这里
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function Tools({
  item,
  reload,
  space,
  me,
  share,
  file,
}: {
  item: DriveItem;
  reload: () => void;
  space: Summary;
  me: string;
  share: () => void;
  file?: Asset;
}) {
  const [copy, copied] = useState("");
  const { steward } = space;
  const canRemove = steward || item.creator === me;
  // A foreground refresh may update the row, but cannot revise the Member's pending decision.
  const [dialog, set] = useState<{ action: string; item: DriveItem; steward: boolean }>();
  const action = dialog?.action;
  const original = dialog?.item ?? item;
  const blocked = changeNotice(original, item);
  const [reason, change] = useState("");
  const permanent = action === "立即永久删除";
  const removing = permanent || action === "移入回收站";
  const close = () => {
    set(undefined);
    change("");
  };
  if (removing && dialog?.steward !== steward) close();
  const done = () => {
    close();
    reload();
  };
  return (
    <>
      <Popover label={`${item.name}的操作`} caption={<MoreIcon />} className="more">
        {!space.archived && (
          <button
            type="button"
            onClick={(event) => {
              event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
              share();
            }}
          >
            分享到帖子
          </button>
        )}
        {file && <Copy asset={file} current={space} copied={copied} />}
        {!space.archived &&
          ["重命名", "移动", ...(canRemove ? ["移入回收站", "立即永久删除"] : [])].map((action) => (
            <button
              key={action}
              className={action === "立即永久删除" ? "warn" : undefined}
              type="button"
              onClick={(event) => {
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                set({ action, item, steward });
              }}
            >
              {action}
            </button>
          ))}
      </Popover>
      {copy && (
        <a className="copy-result" href={copy}>
          查看副本
        </a>
      )}
      {action === "重命名" && (
        <Name
          item={original}
          blocked={blocked}
          space={original.space}
          parent={original.parent}
          close={close}
          done={done}
        />
      )}
      {removing && (
        <Confirm
          title={action}
          blocked={blocked}
          destructive={permanent}
          confirm={permanent ? "确认永久删除" : "确认移入"}
          close={close}
          accept={async () => {
            const target = { id: original.id, version: original.version };
            if (permanent) await call("eraseItem", { ...target, fromTrash: false, confirm: true });
            else await call("trashItem", { ...target, reason });
            done();
          }}
        >
          <strong className="decision-subject">{original.name}</strong>
          {permanent ? (
            <p>
              {original.kind === "folder"
                ? "文件夹及其全部内容（包括已移入回收站的项目）"
                : "这个文件"}
              将永久删除，无法恢复。独立副本会保留。
            </p>
          ) : (
            <p>
              {original.kind === "folder" ? "文件夹及其内容将一同移入回收站。" : ""}30
              天内可恢复。先前移除的项目保留原到期时间。
            </p>
          )}
          {!permanent && steward && (
            <label>
              原因 <small>选填，仅通知受影响的成员</small>
              <input value={reason} maxLength={160} onChange={(e) => change(e.target.value)} />
            </label>
          )}
        </Confirm>
      )}
      {action === "移动" && <Move item={original} blocked={blocked} close={close} done={done} />}
    </>
  );
}

export default function Drive({ space, me }: { space: Summary; me: string }) {
  const loc = useLocation();
  const query = new URLSearchParams(loc.search);
  const target = query.get("item") || undefined;
  const folder = query.get("folder") || undefined;
  const layout: Layout = query.get("layout") === "grid" ? "grid" : "list";
  const list = useLoad("drive", { space: space.id, parent: folder, item: target });
  const fresh =
    list.data && list.applied?.parent === folder && list.applied?.item === target
      ? list.data
      : undefined;
  const parent = target ? fresh?.path.at(-1)?.id : folder;
  const linked = useRef<HTMLButtonElement>(null);
  const ready = !!fresh;
  useLayoutEffect(() => {
    if (ready && restoreScroll()) return;
    const el = linked.current;
    if (!target || !ready || !el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "center" });
    el.classList.add("arrival");
    const timer = window.setTimeout(() => el.classList.remove("arrival"), 900);
    return () => window.clearTimeout(timer);
  }, [target, ready]);
  const scope = `${folder ?? ""}:${target ?? ""}`;
  const [addState, create] = useState<{ scope: string; parent?: string } | null>(null);
  const [sharedState, share] = useState<{ scope: string; item: DriveItem }>();
  const [selectedState, view] = useState<{ scope: string; id: string }>();
  const add = addState?.scope === scope ? addState : null;
  const shared = sharedState?.scope === scope ? sharedState.item : undefined;
  const selected = selectedState?.scope === scope ? selectedState.id : "";
  const listGlide = glideHandlers(".drive-name");
  const files = (fresh?.items ?? []).flatMap((item) => {
    const file = driveFile(item);
    return file ? [{ ...file, item }] : [];
  });
  const byHandle = new Map(files.map((file) => [file.id, file]));
  const chosen = byHandle.get(selected);
  const sequence = files.filter((file) =>
    chosen?.mime.startsWith("image/") ? file.mime.startsWith("image/") : file.id === selected,
  );
  useLayoutEffect(() => {
    if (selected && !chosen) view(undefined);
  }, [selected, chosen]);
  const href = (id?: string) =>
    `?tab=drive${id ? `&folder=${id}` : ""}${layout === "grid" ? "&layout=grid" : ""}`;
  function select(key: Layout) {
    const next = new URLSearchParams(loc.search);
    next.set("layout", key);
    navigate(`${loc.pathname}?${next}`, {
      replace: true,
      transition: "none",
      preserveScroll: true,
    });
  }
  const back = loc.returnContext;
  return (
    <>
      <div className="tools layouts">
        <Switch
          name="网盘视图"
          items={layouts}
          icons={layoutIcons}
          active={layout}
          select={select}
        />
      </div>
      <section className="drive">
        {back && (
          <div className="context-return">
            <button
              type="button"
              className="link"
              onClick={() => {
                if (back.steps && history.length > back.steps) history.go(-back.steps);
                else navigate(back.href, { transition: "drill-out" });
              }}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d="M10 3 5 8l5 5" />
              </svg>
              {back.label}
            </button>
          </div>
        )}
        <div className="location">
          <nav className="crumbs row wrap" aria-label="当前位置">
            <a href={href()}>网盘首页</a>
            {fresh?.path.map((p) => (
              <span key={p.id}>
                <span aria-hidden="true">/</span>
                <a href={href(p.id)}>{p.name}</a>
              </span>
            ))}
          </nav>
          {ready && !space.archived && (
            <>
              <button
                type="button"
                className="create-folder"
                onClick={() => create({ scope, parent })}
              >
                新建文件夹
              </button>
              <DriveUploads parent={parent} space={space.id} reload={list.reload} />
            </>
          )}
        </div>
        {!fresh && !list.error && <Loading />}
        <ErrorText message={list.error} retry={list.reload} />
        <div
          className={layout === "grid" ? "drive-grid" : "drive-list glide-y"}
          {...(layout === "list" ? listGlide : {})}
        >
          {fresh?.items.map((item) => {
            const file = item.handle ? byHandle.get(item.handle) : undefined;
            return (
              <div key={item.id} className={`drive-item drive-${item.kind}`}>
                {file ? (
                  <button
                    type="button"
                    ref={item.id === target ? linked : undefined}
                    className={layout === "list" ? "drive-name row-hit" : "drive-name"}
                    aria-label={`预览${item.name}`}
                    onClick={() => view({ scope, id: file.id })}
                  >
                    {layout === "grid" && (
                      <span className="tile">
                        <Thumb
                          asset={file}
                          fallback={<Glyph folder={false} image={file.mime.startsWith("image/")} />}
                        />
                      </span>
                    )}
                    <span className="row">
                      {layout === "list" && (
                        <Glyph folder={false} image={file.mime.startsWith("image/")} />
                      )}
                      <span className="grow">{file.name}</span>
                      {layout === "list" && <small className="time">{fileSize(file.bytes)}</small>}
                    </span>
                  </button>
                ) : (
                  <a
                    className={layout === "list" ? "drive-name row-hit" : "drive-name"}
                    href={href(item.id)}
                  >
                    <span className="row">
                      <Glyph folder={item.kind === "folder"} />
                      {item.name}
                    </span>
                  </a>
                )}
                {(!space.archived || file) && (
                  <Tools
                    key={String(space.archived)}
                    item={item}
                    file={file}
                    space={space}
                    me={me}
                    share={() => share({ scope, item })}
                    reload={list.reload}
                  />
                )}
              </div>
            );
          })}
        </div>
        {shared && (
          <NewPostDialog space={space} me={me} item={shared} close={() => share(undefined)} />
        )}
        {chosen && (
          <Inspect
            inDrive
            item={chosen.item}
            sequence={{
              files: sequence,
              index: sequence.indexOf(chosen),
              move: (file) => view({ scope, id: file.id }),
            }}
            close={() => view(undefined)}
            unavailable={() => view(undefined)}
          />
        )}
        {!fresh?.items.length && fresh && (
          <p className="empty">{space.archived ? "此空间没有文件。" : "还没有文件。"}</p>
        )}
        {add && (
          <Name
            parent={add.parent}
            space={space.id}
            close={() => create(null)}
            done={() => {
              create(null);
              list.reload();
            }}
          />
        )}
      </section>
    </>
  );
}
