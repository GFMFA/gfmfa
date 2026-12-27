import { ChevronRight, Ellipsis, FileText, Folder, Plus } from "lucide-react";
import { Fragment, useState } from "react";
import { type AssetKey, assets } from "../../assets.ts";
import {
  canCopyAttachment,
  canManageSpace,
  canTrashFolderTree,
  canWriteSpace,
  type DriveFolder,
  type ReferenceBlock,
  type Snapshot,
  type State,
  treeIds,
} from "../../types.ts";
import { keys, photoUrl } from "./Blocks.tsx";
import { Author, Confirm } from "./Common.tsx";
import { asRef, date, type Source, useDesk } from "./desk.ts";

function Preview({ assetKey, title }: { assetKey?: AssetKey; title: string }) {
  const asset = assetKey && assets[assetKey];
  if (!asset) return <p>暂无预览</p>;
  const pages =
    "pages" in asset
      ? asset.pages.map((p) => [p.heading, ...p.lines].join("\n")).join("\n\n")
      : null;
  const image = "url" in asset ? asset.url : null;
  const demo =
    pages ??
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="42" fill="#146c99"/></svg>';
  const url =
    image ??
    (assetKey === "zip"
      ? "data:application/zip;base64,UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA=="
      : `data:${pages ? "text/plain" : "application/octet-stream"};charset=utf-8,${encodeURIComponent(demo)}`);
  return (
    <>
      {image ? (
        <img alt={title} src={image} />
      ) : pages ? (
        <iframe
          title={title}
          sandbox=""
          srcDoc={`<meta charset="utf-8"><style>body{margin:0;background:#ecefed;color:#161918;font:16px/26px system-ui}section{margin:12px;padding:28px 20px;background:white;white-space:pre-line;min-height:200px}section:first-line{font-weight:bold}</style>${pages
            .split("\n\n")
            .map((p) => `<section>${p}</section>`)
            .join("")}`}
        />
      ) : (
        <p>仅支持下载</p>
      )}
      <a href={url} download={pages ? `${title}.txt` : title}>
        {image ? "下载" : pages ? "下载文字版" : "下载演示副本"}
      </a>
    </>
  );
}
export function Attachment({ source }: { source: Source }) {
  const { s, dispatch, show } = useDesk();
  const b = s.posts
    .find((p) => p.id === source.postId)
    ?.entries.find((e) => e.id === source.entryId)
    ?.blocks.find((b) => b.id === source.blockId);
  const spaces = s.spaces.filter((v) =>
    canCopyAttachment(source.postId, source.entryId, source.blockId, v.id, s),
  );
  const [dest, select] = useState(spaces[0]?.id);
  if (b?.kind !== "attachment") return <p>此内容不可用</p>;
  return (
    <>
      <h2>{b.fileName}</h2>
      <Preview title={b.fileName} assetKey={b.assetKey} />
      {spaces.length > 0 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            dispatch({
              type: "copy",
              ...source,
              spaceId: dest,
              folderId: String(new FormData(e.currentTarget).get("folder")) || null,
            });
            show(null);
          }}
        >
          <label>
            目标空间
            <select value={dest} onChange={(e) => select(e.target.value)}>
              {spaces.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <Folders key={dest} spaceId={dest} />
          <button type="submit" className="vb-primary">
            复制到网盘
          </button>
        </form>
      )}
    </>
  );
}
function pathTo(s: State, id: string | null) {
  const path: Snapshot<DriveFolder>[] = [];
  while (id) {
    const f = s.folders.find((f) => f.id === id);
    if (!f) break;
    path.unshift(f);
    id = f.parentId;
  }
  return path;
}
function Folders({
  spaceId,
  except,
  initial,
}: {
  spaceId: string;
  except?: string;
  initial?: string | null;
}) {
  const { s } = useDesk();
  const exclude = except ? treeIds(except, s) : new Set();
  return (
    <label>
      目标文件夹
      <select name="folder" defaultValue={initial ?? ""}>
        <option value="">根目录</option>
        {s.folders
          .filter((f) => f.spaceId === spaceId && f.status === "live" && !exclude.has(f.id))
          .map((f) => (
            <option key={f.id} value={f.id}>
              {pathTo(s, f.id)
                .map((p) => p.name)
                .join(" / ")}
            </option>
          ))}
      </select>
    </label>
  );
}
export function Drive() {
  const { s, space, writable, go, folderId, show } = useDesk();
  const items = [
    ...s.folders.filter((f) => f.parentId === folderId),
    ...s.files.filter((f) => f.folderId === folderId),
  ].filter((i) => i.status === "live" && i.spaceId === space.id);
  const enter = (folderId: string | null) => go("网盘", space.id, { folderId });
  return (
    <>
      <div className="vb-actions vb-crumbs">
        <button type="button" onClick={() => enter(null)}>
          根目录
        </button>
        {pathTo(s, folderId).map((f) => (
          <Fragment key={f.id}>
            /
            <button type="button" onClick={() => enter(f.id)}>
              {f.name}
            </button>
          </Fragment>
        ))}
        {writable && (
          <button type="button" className="vb-link" onClick={() => show("新建文件夹")}>
            <Plus />
            新建文件夹
          </button>
        )}
      </div>
      {!items.length && (
        <p className="vb-empty">
          文件夹为空
          {writable && (
            <button type="button" onClick={() => show("上传文件")}>
              上传文件
            </button>
          )}
        </p>
      )}
      <div className="vb-folders">
        {items.map(
          (i) =>
            "parentId" in i && (
              <div key={i.id} className="vb-row">
                <button type="button" onClick={() => enter(i.id)}>
                  <Folder />
                  {i.name}
                </button>
                <button
                  type="button"
                  aria-label={`${i.name} 详情`}
                  onClick={() => show({ kind: "查看", ref: asRef(i) })}
                >
                  <Ellipsis />
                </button>
              </div>
            ),
        )}
      </div>
      <div className="vb-gallery">
        {items.map((i) => {
          if ("parentId" in i) return null;
          const src = photoUrl(i.assetKey);
          return (
            src && (
              <button
                key={i.id}
                type="button"
                onClick={() => show({ kind: "查看", ref: asRef(i) })}
              >
                <img alt="" src={src} />
                <span>{i.name}</span>
              </button>
            )
          );
        })}
      </div>
      {items.map(
        (i) =>
          !("parentId" in i) &&
          !photoUrl(i.assetKey) && (
            <div className="vb-row" key={i.id}>
              <button type="button" onClick={() => show({ kind: "查看", ref: asRef(i) })}>
                <FileText />
                {i.name}
              </button>
              <span className="vb-meta">{Math.ceil(i.sizeBytes / 1024)} KB</span>
              <ChevronRight />
            </div>
          ),
      )}
    </>
  );
}
export function Inspect({ target }: { target: ReferenceBlock }) {
  const { ctrl, s, dispatch, show, go } = useDesk();
  const i = ctrl.resolveReference(target);
  if (!i) return <p>此内容不可用</p>;
  const folder = "parentId" in i;
  const parent = folder ? i.parentId : i.folderId;
  const writable = canWriteSpace(i.spaceId, s);
  const edit = writable && (canManageSpace(i.spaceId, s) || i.createdBy === s.actorId);
  const ids = { targetKind: target.targetKind, targetId: i.id };
  return (
    <>
      <h2>{i.name}</h2>
      <p className="vb-meta">
        <Author id={i.createdBy} /> · {date(i.createdAt)}
      </p>
      {folder ? (
        <button type="button" onClick={() => go("网盘", i.spaceId, { folderId: i.id })}>
          打开文件夹
        </button>
      ) : (
        <Preview assetKey={i.assetKey} title={i.name} />
      )}
      {writable && (
        <button
          type="button"
          className="vb-link"
          onClick={() => {
            go("帖子", i.spaceId);
            show({ kind: "撰写", share: target });
          }}
        >
          分享到帖子
        </button>
      )}
      {edit && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              dispatch({
                type: "rename",
                ...ids,
                name: String(new FormData(e.currentTarget).get("name")),
              });
            }}
          >
            <label>
              名称
              <input name="name" defaultValue={i.name} required pattern=".*\S.*" />
            </label>
            <button type="submit">重命名</button>
          </form>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              dispatch({
                type: "move",
                ...ids,
                parentId: String(new FormData(e.currentTarget).get("folder")) || null,
              });
              show(null);
            }}
          >
            <Folders spaceId={i.spaceId} initial={parent} except={folder ? i.id : undefined} />
            <button type="submit">移动</button>
          </form>
          {folder && !canTrashFolderTree(i.id, s) ? (
            <p>文件夹包含其他成员的内容，无法删除。</p>
          ) : (
            <Confirm
              label="移入回收站"
              run={() => {
                dispatch({ type: "trash", ...ids });
                show(null);
              }}
            />
          )}
        </>
      )}
    </>
  );
}
export function UploadForm() {
  const { s, space, folderId, dispatch, show } = useDesk();
  const [assetKey, pick] = useState<AssetKey>(keys[0]);
  const [previous, set] = useState<string[] | null>(null);
  const file =
    previous &&
    s.files.find(
      (f) => !previous.includes(f.id) && f.assetKey === assetKey && f.spaceId === space.id,
    );
  return file ? (
    <>
      <p>已上传 {file.name}</p>
      <button
        className="vb-primary"
        type="button"
        onClick={() => show({ kind: "撰写", share: asRef(file) })}
      >
        分享到帖子
      </button>
    </>
  ) : (
    <>
      <select
        aria-label="选择文件"
        value={assetKey}
        onChange={(e) => pick(e.target.value as AssetKey)}
      >
        {keys.map((k) => (
          <option key={k} value={k}>
            {assets[k].fileName}
          </option>
        ))}
      </select>
      {s.uploadStall && <p>上传暂停，请稍后重试。</p>}
      <button
        className="vb-primary"
        disabled={s.uploadStall}
        type="button"
        onClick={() => {
          set(s.files.map((f) => f.id));
          dispatch({ type: "upload", spaceId: space.id, folderId, assetKey });
        }}
      >
        上传
      </button>
    </>
  );
}
