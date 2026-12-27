import { Download, FileText } from "lucide-react";
import { useState } from "react";
import { type AssetKey, assets } from "../../assets.ts";
import { type AttachmentBlock, canCopyAttachment, type Snapshot } from "../../types.ts";
import { type Room, type Row, type Thread, useStudio } from "./studio.tsx";
import { Tree } from "./Tree.tsx";

type Media = { name: string; assetKey?: AssetKey; sizeBytes: number };
export function asset(media: Media) {
  return media.assetKey ? assets[media.assetKey] : undefined;
}
export function DownloadLink({ media }: { media: Media }) {
  const data = asset(media);
  return data && "url" in data ? (
    <a download={media.name} href={data.url}>
      <Download />
      下载
    </a>
  ) : (
    <button
      type="button"
      onClick={() => {
        const a = document.createElement("a");
        a.download = media.name + ".txt";
        a.href =
          "data:text/plain;charset=utf-8," +
          encodeURIComponent(
            [
              "原型文件信息",
              media.name,
              media.sizeBytes + " B",
              data && "pages" in data
                ? data.pages.map((p) => [p.heading, ...p.lines].join("\n")).join("\n")
                : "",
            ].join("\n"),
          );
        a.click();
      }}
      title="原型仅提供文件信息"
    >
      <Download />
      下载
    </button>
  );
}
export function Preview({ media }: { media: Media }) {
  const data = asset(media);
  return (
    <div className="vc-stack">
      {data && "url" in data ? (
        <img src={data.url} alt={media.name} />
      ) : data && "pages" in data ? (
        <iframe
          title={media.name}
          sandbox=""
          srcDoc={
            '<!doctype html><meta charset="utf-8"><style>body{background:#eceff4;color:#181c24;font:16px/25px system-ui;margin:12px}article{padding:24px;min-height:220px;background:white;margin-bottom:12px}h3{font-size:16px}</style>' +
            data.pages
              .map(
                (p) => "<article><h3>" + p.heading + "</h3>" + p.lines.join("<br>") + "</article>",
              )
              .join("")
          }
        />
      ) : (
        <small>仅支持下载</small>
      )}
      <small>{Math.ceil(media.sizeBytes / 1024)} KB</small>
      <DownloadLink media={media} />
    </div>
  );
}
export function Attachment({
  block: b,
  post,
  entry,
}: {
  block: Snapshot<AttachmentBlock>;
  post: Thread;
  entry: Row;
}) {
  const { state: s, open } = useStudio();
  const media = { ...b, name: b.fileName };
  const data = asset(media);
  const preview = () =>
    open({
      title: b.fileName,
      kind: data && "url" in data ? "lightbox" : "preview",
      content: <Preview media={media} />,
    });
  const destinations = s.spaces.filter((v) => canCopyAttachment(post.id, entry.id, b.id, v.id, s));
  return (
    <div className="vc-attachment">
      {data && "url" in data && (
        <button type="button" className="vc-image" onClick={preview}>
          <img src={data.url} alt={b.caption || b.fileName} />
        </button>
      )}
      <div className="vc-caption">
        {data && "url" in data ? (
          <span className="vc-truncate" title={b.fileName}>
            {b.caption || b.fileName}
          </span>
        ) : data && "pages" in data ? (
          <button type="button" onClick={preview} title={b.fileName}>
            <FileText />
            <span className="vc-truncate">{b.fileName}</span>
          </button>
        ) : (
          <span className="vc-truncate" title={b.fileName}>
            {b.fileName} · 仅下载
          </span>
        )}
        <DownloadLink media={media} />
        {!!destinations.length && (
          <button
            type="button"
            onClick={() =>
              open({
                title: "复制到网盘",
                content: (
                  <Copy spaces={destinations} postId={post.id} entryId={entry.id} blockId={b.id} />
                ),
              })
            }
          >
            复制到网盘
          </button>
        )}
      </div>
    </div>
  );
}
function Copy({
  spaces,
  ...ids
}: {
  spaces: Room[];
  postId: string;
  entryId: string;
  blockId: string;
}) {
  const { send } = useStudio();
  const [spaceId, setSpace] = useState(spaces[0].id);
  const [folderId, setFolder] = useState<string | null>(null);
  return (
    <div className="vc-stack">
      <select
        aria-label="目标空间"
        value={spaceId}
        onChange={(e) => {
          setSpace(e.target.value);
          setFolder(null);
        }}
      >
        {spaces.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
      <Tree spaceId={spaceId} current={folderId} select={setFolder} />
      <button
        type="button"
        className="vc-primary"
        onClick={() => send({ type: "copy", spaceId, folderId, ...ids })}
      >
        复制到此处
      </button>
    </div>
  );
}

export const keys = Object.keys(assets) as AssetKey[];
