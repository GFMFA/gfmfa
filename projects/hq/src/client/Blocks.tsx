import { type ReactNode, useContext, useState } from "react";
import type { Block, Prose } from "../content.ts";
import type { Asset } from "../handles.ts";
import { attachment, pack, pictures, prose, reference, sourceParagraphs } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import { Copy } from "./Copy.tsx";
import { Glyph } from "./Folders.tsx";
import { fileSize } from "./file-size.ts";
import { ReadContext } from "./Inline.tsx";
import type { Summary } from "./scope.ts";
import { Text } from "./Text.tsx";
import { Viewer } from "./Viewer.tsx";
import { Chip, Frame, Host } from "./Visuals.tsx";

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
