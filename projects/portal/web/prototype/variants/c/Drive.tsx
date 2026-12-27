import { ChevronDown, FileText, Folder, FolderPlus } from "lucide-react";
import { useState } from "react";
import { type AssetKey, assets } from "../../assets.ts";
import {
  canManageSpace,
  canTrashFolderTree,
  type DriveFile,
  type DriveFolder,
  reference,
  type Snapshot,
} from "../../types.ts";
import { Composer } from "./Composer.tsx";
import { asset, DownloadLink, keys, Preview } from "./Media.tsx";
import { Author, date, More, useStudio } from "./studio.tsx";
import { Tree } from "./Tree.tsx";

type Item = Snapshot<DriveFile | DriveFolder>;
export function Drive({ folder }: { folder: string | null }) {
  const { state: s, room, go, open } = useStudio();
  const spaceId = room.id;
  const path: Snapshot<DriveFolder>[] = [];
  for (let id = folder; id; ) {
    const f = s.folders.find((f) => f.id === id);
    if (!f) break;
    path.unshift(f);
    id = f.parentId;
  }
  const visit = (id: string | null) => go({ space: spaceId, drive: true, folder: id });
  const items = [...s.folders, ...s.files].filter(
    (f) =>
      f.spaceId === spaceId &&
      f.status === "live" &&
      ("parentId" in f ? f.parentId : f.folderId) === folder,
  );
  const create = () => open({ title: "新建文件夹", content: <Naming folder={folder} /> });
  return (
    <>
      <div className="vc-path">
        <button
          type="button"
          className="vc-mobile"
          onClick={(e) =>
            open({
              title: "目录树",
              kind: "tree",
              anchor: e.currentTarget.getBoundingClientRect(),
              content: <Tree spaceId={spaceId} current={folder} select={visit} />,
            })
          }
        >
          目录树
          <ChevronDown />
        </button>
        <div className="vc-crumb">
          <button type="button" onClick={() => visit(null)}>
            根目录
          </button>
          {path.map((f) => (
            <button type="button" key={f.id} onClick={() => visit(f.id)}>
              /　{f.name}
            </button>
          ))}
        </div>
        {!room.archived && (
          <button type="button" aria-label="新建文件夹" title="新建文件夹" onClick={create}>
            <FolderPlus />
          </button>
        )}
      </div>
      <div className="vc-folders">
        {items.map(
          (f) =>
            "parentId" in f && (
              <article className="vc-folder" key={f.id}>
                <Folder />
                <div className="vc-grow">
                  <button type="button" className="vc-hit vc-truncate" onClick={() => visit(f.id)}>
                    {f.name}
                  </button>
                  <div className="vc-meta">
                    <Author id={f.createdBy} />
                  </div>
                </div>
                {!room.archived && <ItemMenu item={f} />}
              </article>
            ),
        )}
      </div>
      {items.some((f) => "folderId" in f) && (
        <section className="vc-files">
          <div className="vc-file-row vc-wide">
            <span>文件名</span>
            <span>上传者</span>
            <span>日期</span>
            <span>大小</span>
          </div>
          {items.map((f) => {
            if ("parentId" in f) return null;
            const data = asset(f);
            return (
              <article className="vc-file-row" key={f.id}>
                <button
                  type="button"
                  className="vc-hit"
                  onClick={() =>
                    open({ title: f.name, kind: "preview", content: <Preview media={f} /> })
                  }
                >
                  {data && "url" in data ? <img src={data.url} alt="" /> : <FileText />}
                  <span className="vc-truncate">{f.name}</span>
                </button>
                <Author id={f.createdBy} />
                <small>{date(f.createdAt)}</small>
                <small>{Math.ceil(f.sizeBytes / 1024)} KB</small>
                {!room.archived && <ItemMenu item={f} />}
              </article>
            );
          })}
        </section>
      )}
      {!items.length && (
        <div className="vc-empty">
          这里还没有文件
          {!room.archived && (
            <div className="vc-line">
              <button type="button" onClick={create}>
                新建文件夹
              </button>
              <button
                type="button"
                onClick={() =>
                  open({ title: "上传文件", content: <UploadFiles folder={folder} /> })
                }
              >
                上传文件
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
export function targetOf(f: Item) {
  return { targetId: f.id, targetKind: "parentId" in f ? ("folder" as const) : ("file" as const) };
}
function Naming({ item, folder }: { item?: Item; folder?: string | null }) {
  const { send, room } = useStudio();
  const [value, setValue] = useState(item?.name ?? "");
  return (
    <form
      className="vc-stack"
      onSubmit={(e) => {
        e.preventDefault();
        send(
          item
            ? { type: "rename", ...targetOf(item), name: value }
            : { type: "create-folder", spaceId: room.id, parentId: folder ?? null, name: value },
        );
      }}
    >
      <input
        aria-label="名称"
        placeholder="名称"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit" className="vc-primary" disabled={!value.trim()}>
        保存
      </button>
    </form>
  );
}
function ItemMenu({ item: f }: { item: Item }) {
  const { state: s, open, send } = useStudio();
  const target = targetOf(f);
  const own = canManageSpace(f.spaceId, s) || s.actorId === f.createdBy;
  const allowed = !("parentId" in f) || canTrashFolderTree(f.id, s);
  return (
    <More>
      <button
        type="button"
        onClick={() =>
          open({
            title: "分享至新帖",
            content: <Composer share={reference(target.targetKind, f.id)} />,
          })
        }
      >
        分享至新帖
      </button>
      {"folderId" in f && <DownloadLink media={f} />}
      {own && (
        <>
          <button
            type="button"
            onClick={() => open({ title: "重命名", content: <Naming item={f} /> })}
          >
            重命名
          </button>
          <button
            type="button"
            onClick={() =>
              open({
                title: "移动到",
                content: (
                  <Tree
                    current={"parentId" in f ? f.parentId : f.folderId}
                    spaceId={f.spaceId}
                    exclude={f.id}
                    select={(parentId) => send({ type: "move", ...target, parentId })}
                  />
                ),
              })
            }
          >
            移动
          </button>
          <button
            type="button"
            disabled={!allowed}
            onClick={() => send({ type: "trash", ...target })}
          >
            移入回收站
          </button>
          {!allowed && <small>目录包含其他成员的内容，无法移入回收站。</small>}
        </>
      )}
    </More>
  );
}
export function UploadFiles({ folder }: { folder: string | null }) {
  const { state: s, room, dispatch, open } = useStudio();
  const [key, setKey] = useState<AssetKey>(keys[0]);
  const [before, setBefore] = useState<string[] | null>(null);
  const added =
    before &&
    s.files.find(
      (f) =>
        !before.includes(f.id) &&
        f.folderId === folder &&
        f.spaceId === room.id &&
        f.assetKey === key,
    );
  return (
    <div className="vc-stack">
      {added ? (
        <>
          <p>已上传 {added.name}</p>
          <button
            type="button"
            className="vc-primary"
            onClick={() =>
              open({
                title: "分享至新帖",
                content: <Composer share={reference("file", added.id)} />,
              })
            }
          >
            分享至新帖
          </button>
        </>
      ) : (
        <>
          <select
            aria-label="选择文件"
            value={key}
            onChange={(e) => setKey(e.target.value as AssetKey)}
          >
            {keys.map((k) => (
              <option key={k} value={k}>
                {assets[k].fileName}
              </option>
            ))}
          </select>
          {s.uploadStall && <small>上传已暂停</small>}
          <button
            type="button"
            className="vc-primary"
            disabled={s.uploadStall}
            onClick={() => {
              setBefore(s.files.map((f) => f.id));
              dispatch({ type: "upload", spaceId: room.id, folderId: folder, assetKey: key });
            }}
          >
            上传
          </button>
        </>
      )}
    </div>
  );
}
