import { createContext, createElement, type ReactNode, useContext, useState } from "react";
import type { Block, Inline, Prose, ProseLine } from "../content.ts";
import type { Asset } from "../handles.ts";
import type { Calls } from "../http.ts";
import { attachment, pack, pictures, prose, reference, sourceParagraphs } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import { Popover } from "./Controls.tsx";
import { Copy } from "./Copy.tsx";
import { Glyph } from "./Folders.tsx";
import { historicalName } from "./Profiles.tsx";
import { fileSize, type Summary } from "./ui.tsx";
import { Viewer } from "./Viewer.tsx";
import { Chip, Frame, Host } from "./Visuals.tsx";

export const DraftLabels = createContext<Map<string, string> | null>(null);

export const ReadContext = createContext<
  (Pick<Calls["readPost"]["output"], "targets" | "bylines"> & { jump: (id: string) => void }) | null
>(null);

export function EntryPreview({ id, reply = false }: { id: string; reply?: boolean }) {
  const reading = useContext(ReadContext);
  const entry = reading?.targets[id];
  if (!reading || !entry) return reply ? "回复 此内容不可用" : "此内容不可用";
  const author = reading.bylines[entry.author];
  return (
    <Popover
      label={`${reply ? "查看回复对象" : "帖内引用"} #${entry.seq}`}
      preview
      className={reply ? "link reply-target" : "semantic"}
      caption={`${reply ? "回复 " : ""}#${entry.seq}`}
    >
      <span className="preview">
        <small>
          {historicalName(author.name, author.active)} · #{entry.seq}
        </small>
        <span>{entry.summary}</span>
        <button
          type="button"
          className="link"
          onClick={(e) => {
            e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
            reading.jump(entry.id);
          }}
        >
          跳到 #{entry.seq}
        </button>
      </span>
    </Popover>
  );
}

function Token({ item }: { item: Extract<Inline, { kind: "citation" | "mention" }> }) {
  const reading = useContext(ReadContext);
  const labels = useContext(DraftLabels);
  if (labels)
    return (
      <span className="semantic">
        {labels.get(item.kind === "mention" ? item.member : item.entry) ?? "此内容不可用"}
      </span>
    );
  if (!reading) return "此内容不可用";
  if (item.kind === "mention") {
    const member = reading.bylines[item.member];
    return member ? (
      <span className="semantic">
        @{member.name}
        {!member.active && " 已停用"}
      </span>
    ) : (
      "此内容不可用"
    );
  }
  return <EntryPreview id={item.entry} />;
}

function word(item: Inline): ReactNode {
  if (item.kind === "web")
    return (
      <a href={item.url} target="_blank" rel="noreferrer">
        {item.label || item.url}
      </a>
    );
  if (item.kind !== "text") return <Token item={item} />;
  let text: ReactNode = item.text;
  for (const mark of item.marks ?? []) {
    text = createElement(
      { bold: "strong", italic: "em", strike: "s", code: "code" }[mark],
      null,
      text,
    );
  }
  return text;
}

function inline(content: Inline[]) {
  // Within an immutable revision, positions distinguish even identical words.
  const words = [];
  for (const [position, item] of content.entries())
    words.push(<span key={position}>{word(item)}</span>);
  return words;
}

function line(item: ProseLine, toggle?: () => void) {
  switch (item.kind) {
    case "heading":
      return createElement(`h${Math.max(2, item.level)}`, null, inline(item.content));
    case "quote":
      return <blockquote>{inline(item.content)}</blockquote>;
    case "code":
      return (
        <pre>
          <code>{item.text}</code>
        </pre>
      );
    case "check":
      return (
        <label className="choice">
          <input type="checkbox" checked={item.checked} disabled={!toggle} onChange={toggle} />
          {item.text}
        </label>
      );
    case "table": {
      const rows = [];
      for (const [index, row] of item.rows.entries()) {
        const Cell = index === 0 ? "th" : "td";
        const cells = [];
        for (const [column, cell] of row.entries()) {
          cells.push(
            <Cell key={column} style={{ textAlign: item.align?.[column] ?? undefined }}>
              {inline(cell)}
            </Cell>,
          );
        }
        rows.push(<tr key={index}>{cells}</tr>);
      }
      return (
        <table>
          <thead>{rows[0]}</thead>
          <tbody>{rows.slice(1)}</tbody>
        </table>
      );
    }
    default:
      // A single link can wrap with its sentence. Adjacent targets need separate hit boxes.
      return (
        <p
          className={
            item.content.filter((part) => part.kind === "web" || part.kind === "citation")
              .length === 1
              ? "single-target"
              : undefined
          }
        >
          {inline(item.content)}
        </p>
      );
  }
}

export function Text({ prose, toggle }: { prose: Prose; toggle?: (i: number) => void }) {
  const nodes: ReactNode[] = [];
  for (let index = 0; index < prose.data.length; index++) {
    const row = prose.data[index];
    if (row.kind === "bullet" || row.kind === "ordered") {
      const group = [];
      for (; index < prose.data.length; index++) {
        const item = prose.data[index];
        if (item.kind !== row.kind) break;
        group.push(<li key={index}>{inline(item.content)}</li>);
      }
      nodes.push(createElement(row.kind === "ordered" ? "ol" : "ul", { key: index - 1 }, group));
      index--;
    } else
      nodes.push(<div key={index}>{line(row, toggle ? toggle.bind(null, index) : undefined)}</div>);
  }
  return <div className="prose">{nodes}</div>;
}

type Props = {
  entry?: Pick<Entry, "id" | "seq">;
  blocks: Block[];
  space: Summary;
  links: Record<string, DriveItem>;
  assets: Record<string, Asset>;
  render?: (block: Prose) => ReactNode;
  draftPicture?: (id: string) => ReactNode;
};

export function Blocks({ blocks, space, assets, links, render, entry, draftPicture }: Props) {
  const reading = useContext(ReadContext);
  const [selected, open] = useState("");
  const files = pictures(blocks, assets, {}).map((file) => ({
    ...file,
    seq: entry?.seq,
    jump: entry && reading ? () => reading.jump(entry.id) : undefined,
  }));
  const current = assets[selected];
  const labels = sourceParagraphs(blocks, assets);
  function renderBlock(block: Block) {
    if (prose(block)) return render ? render(block) : <Text key={block.id} prose={block} />;
    if (reference(block)) return <Chip key={block.id} item={links[block.data.target]} />;
    if (!attachment(block)) return <p key={block.id}>此内容暂不支持</p>;
    const asset = assets[block.data.handle];
    if (!asset) return <p key={block.id}>此内容不可用</p>;
    const photo = files.find((photo) => photo.key === block.id);
    if (photo)
      return (
        <figure key={block.id} className="object-card photo-card">
          {draftPicture ? (
            <div className="picture">{draftPicture(block.id)}</div>
          ) : (
            <Frame asset={photo} open={() => open(asset.id)} />
          )}
          <figcaption className="object-footer photo-note">
            {photo.caption ? (
              <p className="object-caption">{photo.caption}</p>
            ) : (
              <p className="object-name">
                <Glyph folder={false} image />
                <span>{photo.name}</span>
              </p>
            )}
            {photo.source && <Host source={photo.source} picture={photo.name} />}
            {!draftPicture && <Copy asset={photo} current={space} compact />}
          </figcaption>
        </figure>
      );
    return (
      <fieldset key={block.id} aria-label={asset.name} className="object-row file-row row wrap">
        {draftPicture ? (
          <span className="object-trigger row">
            <Glyph folder={false} />
            <span>{asset.name}</span>
          </span>
        ) : (
          <button type="button" className="object-trigger row" onClick={() => open(asset.id)}>
            <Glyph folder={false} />
            <span>{asset.name}</span>
          </button>
        )}
        {block.data.caption && <small className="object-note">{block.data.caption}</small>}
        <small className="time end">{fileSize(asset.bytes)}</small>
        {!draftPicture && <Copy asset={asset} current={space} />}
      </fieldset>
    );
  }
  return (
    <>
      {pack(blocks, assets).map((run) =>
        run.kind === "single" && labels.some((label) => label.id === run.blocks[0].id) ? null : (
          <div
            key={run.blocks[0].id}
            className={
              run.kind === "images" ? "photos" : run.kind === "links" ? "chips row wrap" : run.kind
            }
          >
            {run.blocks.map(renderBlock)}
          </div>
        ),
      )}
      {current && (
        <Viewer
          files={current.mime.startsWith("image/") ? files : [current]}
          selected={files.find((file) => file.id === selected)?.key ?? selected}
          move={(file) => open(file.id)}
          close={() => open("")}
        />
      )}
    </>
  );
}
