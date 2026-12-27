import { Ban, FileText, Folder, ImageIcon, Paperclip } from "lucide-react";
import { Fragment } from "react";
import Markdown from "react-markdown";
import { type AssetKey, assets } from "../../assets.ts";
import {
  type AttachmentBlock,
  canCopyAttachment,
  type InlineToken,
  type ReferenceBlock,
  type Snapshot,
} from "../../types.ts";
import { Author } from "./Common.tsx";
import { type Line, type Source, type Story, useDesk } from "./desk.ts";

export const keys = Object.keys(assets) as AssetKey[];
export function Jump({ line }: { line?: Line }) {
  return line?.status === "live" ? (
    <button
      className="vb-link"
      type="button"
      onClick={() => document.getElementById(line.id)?.scrollIntoView()}
    >
      #{line.seq}
    </button>
  ) : (
    <span>此内容不可用</span>
  );
}
export function photoUrl(key?: AssetKey) {
  const asset = key && assets[key];
  return asset && "url" in asset ? asset.url : undefined;
}
// Repeated cells and mentions are legal. Editing a text segment must not remount its textarea.
export function keyedParts<T extends string | InlineToken>(parts: readonly T[], editing = false) {
  const counts = new Map<string, number>();
  return parts.map((value) => {
    const id = editing && typeof value === "string" ? "text" : JSON.stringify(value);
    const count = counts.get(id) ?? 0;
    counts.set(id, count + 1);
    return { value, key: `${id}:${count}` };
  });
}
export function Prose({ segments, post }: { segments: Snapshot<InlineToken[]>; post: Story }) {
  const source = segments
    .map((t, i) => (typeof t === "string" ? t : `[引用](#vb-token-${i})`))
    .join("");
  function markdown(value: string) {
    return (
      <Markdown
        components={{
          a: ({ href, children }) => {
            const token = href?.startsWith("#vb-token-") ? segments[Number(href.slice(10))] : null;
            if (token && typeof token !== "string") {
              if (token.kind === "mention") return <Author id={token.memberId} mention />;
              if (token.kind === "entry_ref")
                return <Jump line={post.entries.find((e) => e.id === token.entryId)} />;
              href = token.href;
              children = token.label;
            }
            return href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              children
            );
          },
          img: ({ alt }) => <>{alt}</>,
        }}
      >
        {value}
      </Markdown>
    );
  }
  return (
    <>
      {keyedParts(
        source.split(/(\x60{3}[\s\S]*?\x60{3}|^\|[^\n]+\|\n\|[ :|-]+\|(?:\n\|[^\n]+\|)+)/gm),
      ).map(({ value: part, key }, i) => {
        if (i % 2 && part.startsWith("|")) {
          const [head, , ...rows] = part.split("\n");
          const cells = (line: string) => line.slice(1, -1).split("|");
          return (
            <div key={key} className="vb-table">
              <table>
                <thead>
                  <tr>
                    {keyedParts(cells(head)).map(({ value: c, key }) => (
                      <th key={key}>{markdown(c.trim())}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {keyedParts(rows).map(({ value: row, key }) => (
                    <tr key={key}>
                      {keyedParts(cells(row)).map(({ value: c, key }) => (
                        <td key={key}>{markdown(c.trim())}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return <Fragment key={key}>{markdown(part)}</Fragment>;
      })}
    </>
  );
}
export function Reference({ target }: { target: ReferenceBlock }) {
  const { ctrl, show, go } = useDesk();
  const item = ctrl.resolveReference(target);
  return item ? (
    <button
      type="button"
      className="vb-ref"
      onClick={() =>
        "parentId" in item
          ? go("网盘", item.spaceId, { folderId: item.id })
          : show({ kind: "查看", ref: target })
      }
    >
      {"parentId" in item ? <Folder /> : photoUrl(item.assetKey) ? <ImageIcon /> : <FileText />}
      {item.name}
    </button>
  ) : (
    <span className="vb-ref vb-meta">
      <Ban />
      此内容不可用
    </span>
  );
}
export function FileBlock({
  block: b,
  source,
}: {
  block: Snapshot<AttachmentBlock>;
  source: Source;
}) {
  const { show, s } = useDesk();
  const canCopy = s.spaces.some((v) =>
    canCopyAttachment(source.postId, source.entryId, source.blockId, v.id, s),
  );
  const image = photoUrl(b.assetKey);
  const open = () => show({ kind: "附件", source });
  const copy = canCopy && (
    <button type="button" className="vb-link" onClick={open}>
      复制到网盘
    </button>
  );
  if (!image)
    return (
      <div className="vb-file">
        <button type="button" onClick={open}>
          <Paperclip />
          <span>{b.fileName}</span>
        </button>
        {copy}
      </div>
    );
  return (
    <figure>
      <button type="button" className="vb-image" onClick={open}>
        <img alt={b.caption || b.fileName} src={image} />
      </button>
      <figcaption>
        <span>{b.caption || b.fileName}</span>
        <a href={image} download={b.fileName}>
          下载
        </a>
        {copy}
      </figcaption>
    </figure>
  );
}
