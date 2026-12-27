import {
  ChevronRight,
  Download,
  Ellipsis,
  FileText,
  Folder,
  FolderPlus,
  LayoutGrid,
  List,
  Paperclip,
  Plus,
} from "lucide-react";
import { useState } from "react";
import { type AssetKey, assets } from "../../assets.ts";
import {
  canTrashFolderTree,
  canWriteSpace,
  type DriveFolder,
  type Snapshot,
  type State,
  treeIds,
} from "../../types.ts";
import { Person } from "./Identity.tsx";
import { date, type Item, type Media, type Panel, useUI } from "./workspace.ts";

export function target(item: Item) {
  return {
    targetId: item.id,
    targetKind: "parentId" in item ? ("folder" as const) : ("file" as const),
  };
}
function path(s: State, id: string | null) {
  const list: Snapshot<DriveFolder>[] = [];
  for (let f = s.folders.find((v) => v.id === id); f; ) {
    list.unshift(f);
    const parent: string | null = f.parentId;
    f = s.folders.find((v) => v.id === parent);
  }
  return list;
}

export function preview(file: Media) {
  const asset = file.assetKey && assets[file.assetKey];
  return asset && asset.mimeType === file.mimeType && !("downloadOnly" in asset) ? asset : null;
}
// The fixture supplies page text rather than a PDF stream. Rasterize the same pages for download.
function pdfData(
  pages: (typeof assets)["pdf-book"]["pages"] | (typeof assets)["pdf-board"]["pages"],
) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " +
      pages.length +
      " /Kids [" +
      pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ") +
      "] >>",
  ];
  for (const page of pages) {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 1400;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Canvas unavailable");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 1000, 1400);
    ctx.fillStyle = "black";
    [page.heading, ...page.lines].forEach((text, i) => {
      ctx.font = i ? "32px sans-serif" : "bold 48px sans-serif";
      ctx.fillText(text, 70, 140 + i * 90);
    });
    const jpg = atob(canvas.toDataURL("image/jpeg").split(",")[1]);
    const id = objects.length + 1,
      command = "q 500 0 0 700 0 0 cm /I Do Q";
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources << /XObject << /I " +
        (id + 1) +
        " 0 R >> >> /Contents " +
        (id + 2) +
        " 0 R >>",
      "<< /Type /XObject /Subtype /Image /Width 1000 /Height 1400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
        jpg.length +
        " >>\nstream\n" +
        jpg +
        "\nendstream",
      `<< /Length ${command.length} >>\nstream\n${command}\nendstream`,
    );
  }
  let pdf = "%PDF-1.4\n",
    xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((obj, i) => {
    xref += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  return (
    "data:application/pdf;base64," +
    btoa(
      pdf +
        xref +
        "trailer\n<< /Root 1 0 R /Size " +
        (objects.length + 1) +
        " >>\nstartxref\n" +
        pdf.length +
        "\n%%EOF",
    )
  );
}
export function Save({ file, name }: { file: Media; name: string }) {
  const data = preview(file);
  return (
    <button
      type="button"
      onClick={() => {
        const a = document.createElement("a");
        a.download = name;
        a.href = data
          ? "url" in data
            ? data.url
            : pdfData(data.pages)
          : "data:application/octet-stream;base64," +
            btoa(
              file.assetKey === "zip"
                ? `PK\x05\x06${"\0".repeat(18)}`
                : '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="42"/></svg>',
            );
        a.click();
      }}
      disabled={!file.assetKey}
    >
      <Download />
      下载{data ? "" : "示例"}
    </button>
  );
}

export function MediaView({
  file,
  name,
  lightbox,
}: {
  file: Media;
  name: string;
  lightbox?: boolean;
}) {
  const data = preview(file);
  const { open } = useUI();
  return (
    <div className="va-stack">
      {data ? (
        "url" in data ? (
          lightbox ? (
            <img className="va-lightbox" src={data.url} alt={name} />
          ) : (
            <button
              className="va-image"
              type="button"
              onClick={() => open({ kind: "预览", file, name })}
            >
              <img src={data.url} alt={name} />
            </button>
          )
        ) : (
          <iframe
            title={name}
            sandbox=""
            srcDoc={
              '<meta charset="utf-8"><style>body{background:#eef1f6;color:#111318;font:16px/26px system-ui,sans-serif}section{padding:8%;background:white;margin-bottom:12px;min-height:40vh}</style>' +
              data.pages
                .map(
                  (p) =>
                    "<section><strong>" +
                    p.heading +
                    "</strong>" +
                    p.lines.map((l) => "<p>" + l + "</p>").join("") +
                    "</section>",
                )
                .join("")
            }
          />
        )
      ) : (
        <p className="va-note">{file.assetKey ? "仅支持下载" : "未提供预览文件"}</p>
      )}
      <Save file={file} name={name} />
    </div>
  );
}
function Folders({ spaceId, exclude }: { spaceId: string; exclude?: string }) {
  const { state: s } = useUI();
  const skip = exclude ? treeIds(exclude, s) : new Set<string>();
  return (
    <>
      <option value="">根目录</option>
      {s.folders
        .filter((f) => f.spaceId === spaceId && f.status === "live" && !skip.has(f.id))
        .map((f) => (
          <option key={f.id} value={f.id}>
            {path(s, f.id)
              .map((v) => v.name)
              .join(" / ")}
          </option>
        ))}
    </>
  );
}
export function Copy({ panel }: { panel: Extract<Panel, { kind: "复制到网盘" }> }) {
  const { state: s, finish } = useUI();
  const writable = s.spaces.filter((v) => canWriteSpace(v.id, s));
  const [spaceId, set] = useState(writable[0]?.id ?? "");
  return (
    <form
      className="va-stack"
      onSubmit={(e) => {
        e.preventDefault();
        const { postId, entryId, blockId } = panel;
        finish({
          type: "copy",
          postId,
          entryId,
          blockId,
          spaceId,
          folderId: String(new FormData(e.currentTarget).get("folder")) || null,
        });
      }}
    >
      <label>
        目标空间
        <select value={spaceId} onChange={(e) => set(e.target.value)}>
          {writable.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        目标文件夹
        <select key={spaceId} name="folder">
          <Folders spaceId={spaceId} />
        </select>
      </label>
      <button
        type="submit"
        className="va-primary"
        disabled={!writable.some((v) => v.id === spaceId)}
      >
        复制
      </button>
    </form>
  );
}
export function Choices({ pick }: { pick: (key: AssetKey) => void }) {
  return (
    <div>
      {(Object.keys(assets) as AssetKey[]).map((key) => (
        <button type="button" className="va-choice" key={key} onClick={() => pick(key)}>
          <Paperclip />
          {assets[key].fileName}
        </button>
      ))}
    </div>
  );
}
export function Upload({ folderId }: { folderId: string | null }) {
  const { space, state: s, dispatch, open } = useUI();
  const [before, set] = useState<number>();
  const latest = before !== undefined && s.files.length > before ? s.files.at(-1) : undefined;
  if (latest)
    return (
      <div className="va-stack">
        <strong>{latest.name}</strong>
        <button
          type="button"
          className="va-primary"
          onClick={() => open({ kind: "发新帖", share: latest.id })}
        >
          分享至帖子
        </button>
        <button type="button" onClick={() => open({ kind: "文件详情", id: latest.id })}>
          查看文件
        </button>
      </div>
    );
  return (
    <>
      {s.uploadStall && <p>上传已暂停</p>}
      <Choices
        pick={(assetKey) => {
          set(s.files.length);
          dispatch({ type: "upload", spaceId: space.id, folderId, assetKey });
        }}
      />
    </>
  );
}
export function Details({ item }: { item: Item }) {
  const { space, state: s, manager, finish, open } = useUI();
  const folder = "parentId" in item;
  const parent = folder ? item.parentId : item.folderId;
  const mutable = !space.archived && (manager || item.createdBy === s.actorId);
  const blocked = folder && !canTrashFolderTree(item.id, s);
  return (
    <div className="va-stack">
      <h2>{item.name}</h2>
      <div className="va-note">
        <Person id={item.createdBy} /> · {date(item.createdAt)}
        {!folder && " · " + Math.ceil(item.sizeBytes / 1024) + " KB"}
      </div>
      {!folder && <MediaView file={item} name={item.name} />}
      {!space.archived && (
        <button
          type="button"
          className="va-primary"
          onClick={() => open({ kind: "发新帖", share: item.id })}
        >
          分享至帖子
        </button>
      )}
      {blocked && !mutable && !space.archived && (
        <p className="va-note">仅创建者或空间管理员可删除此文件夹。</p>
      )}
      {mutable && (
        <>
          <form
            className="va-line"
            onSubmit={(e) => {
              e.preventDefault();
              finish({
                type: "rename",
                ...target(item),
                name: String(new FormData(e.currentTarget).get("name")),
              });
            }}
          >
            <input aria-label="名称" name="name" defaultValue={item.name} required />
            <button type="submit">重命名</button>
          </form>
          <form
            className="va-line"
            onSubmit={(e) => {
              e.preventDefault();
              finish({
                type: "move",
                ...target(item),
                parentId: String(new FormData(e.currentTarget).get("parent")) || null,
              });
            }}
          >
            <select name="parent" aria-label="移动到" defaultValue={parent ?? ""}>
              <Folders spaceId={space.id} exclude={folder ? item.id : undefined} />
            </select>
            <button type="submit">移动</button>
          </form>
          {blocked && <p className="va-note">目录包含其他成员的内容，无法移入回收站。</p>}
          <button
            type="button"
            disabled={blocked}
            onClick={() => finish({ type: "trash", ...target(item) })}
          >
            移入回收站
          </button>
        </>
      )}
    </div>
  );
}
export function Drive({ folderId }: { folderId: string | null }) {
  const { state: s, space, go, open } = useUI();
  const [grid, set] = useState(true);
  const enter = (folderId: string | null) => go({ tab: "网盘", spaceId: space.id, folderId });
  const items = [
    ...s.folders.filter((f) => f.parentId === folderId),
    ...s.files.filter((f) => f.folderId === folderId),
  ].filter((f) => f.spaceId === space.id && f.status === "live");
  const folders = items.filter((f) => "parentId" in f);
  const files = items.filter((f) => "folderId" in f);
  const details = (id: string) => open({ kind: "文件详情", id });
  return (
    <>
      <div className="va-between va-tools">
        <nav className="va-wrap">
          <button type="button" onClick={() => enter(null)}>
            网盘
          </button>
          {path(s, folderId).map((f) => (
            <button type="button" key={f.id} onClick={() => enter(f.id)}>
              <ChevronRight />
              {f.name}
            </button>
          ))}
        </nav>
        <div className="va-line">
          {!space.archived && (
            <button
              type="button"
              aria-label="新建文件夹"
              title="新建文件夹"
              onClick={() => open({ kind: "新建文件夹" })}
            >
              <FolderPlus />
            </button>
          )}
          <div className="va-segment">
            <button type="button" aria-label="网格" aria-pressed={grid} onClick={() => set(true)}>
              <LayoutGrid />
            </button>
            <button type="button" aria-label="列表" aria-pressed={!grid} onClick={() => set(false)}>
              <List />
            </button>
          </div>
        </div>
      </div>
      {folders.length > 0 && (
        <section className="va-section">
          <h2>文件夹</h2>
          <div className="va-grid">
            {folders.map((f) => {
              const count =
                s.files.filter((i) => i.folderId === f.id && i.status === "live").length +
                s.folders.filter((i) => i.parentId === f.id && i.status === "live").length;
              return (
                <div className="va-folder" key={f.id}>
                  <button type="button" onClick={() => enter(f.id)}>
                    <Folder />
                    <span>
                      {f.name}
                      <small>{count} 项</small>
                    </span>
                  </button>
                  <button type="button" aria-label={f.name + " 设置"} onClick={() => details(f.id)}>
                    <Ellipsis />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}
      {files.length > 0 && (
        <section className="va-section">
          <h2>文件</h2>
          <div className={grid ? "va-grid" : "va-list"}>
            {files.map((f) => {
              const data = preview(f);
              const image = data && "url" in data;
              return (
                <button
                  className={image ? "va-file va-photo" : "va-file"}
                  type="button"
                  key={f.id}
                  onClick={() => details(f.id)}
                >
                  {image ? <img alt="" src={data.url} /> : <FileText />}
                  <span>
                    {f.name}
                    <small>
                      {f.name.split(".").at(-1)?.toUpperCase()} · {Math.ceil(f.sizeBytes / 1024)} KB
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      {!items.length && (
        <div className="va-empty">
          文件夹为空
          {!space.archived && (
            <button type="button" onClick={() => open({ kind: "上传文件" })}>
              <Plus />
              上传文件
            </button>
          )}
        </div>
      )}
    </>
  );
}
