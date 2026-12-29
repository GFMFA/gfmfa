import { useState } from "react";
import type { Calls } from "../http.ts";
import { type Photo, pictures, reference, sources } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import { Glyph } from "./Folders.tsx";
import { stamp } from "./PostList.tsx";
import { Byline } from "./Profiles.tsx";
import { spacePath } from "./scope.ts";
import { Thumb, Viewer } from "./Viewer.tsx";
import "./views.css";

export function Chip({ item }: { item?: DriveItem }) {
  if (!item) return <span className="muted">此内容不可用</span>;
  const folder = item.kind === "folder";
  const href = `${spacePath(item.space)}?tab=drive&${folder ? "folder=" : "item="}${item.id}`;
  return (
    <a className="chip row" href={href}>
      <Glyph folder={folder} />
      {item.name}
    </a>
  );
}

export function Host({ source }: { source: URL }) {
  return (
    <a className="host" target="_blank" rel="noreferrer" href={source.href}>
      {source.host}
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}

export function Frame({ asset, open }: { asset: Photo; open: () => void }) {
  return (
    <button type="button" aria-label={`预览${asset.name}`} className="picture" onClick={open}>
      <Thumb asset={asset} />
    </button>
  );
}

type Props = {
  table: boolean;
  reading: Calls["readPost"]["output"];
  jump: (id: string) => void;
  filter: string;
  search: (value: string) => void;
};
export default function Visuals({ reading, table, jump, filter, search }: Props) {
  const [selected, view] = useState("");
  const { assets, links, bylines } = reading;
  // A pending view change can still carry the previous discussion's group anchors.
  const replies = reading.replies.filter((row) => !row.unavailable);
  const files = replies.flatMap((row) =>
    pictures(row.blocks, assets, links).map((photo) => ({
      ...photo,
      key: `${row.id}:${photo.key}`,
      entry: row.id,
      seq: row.seq,
      jump: () => jump(row.id),
    })),
  );
  const frame = (photo: Photo) => (
    <Frame key={photo.key} asset={photo} open={() => view(photo.key)} />
  );
  const meta = (row: Entry) => (
    <div className="row meta wrap">
      <Byline id={row.author} author={bylines[row.author]} />
      <span className="cap sequence">#{row.seq}</span>
      <time className="time" dateTime={new Date(row.created).toISOString()}>
        {stamp(row.created)}
      </time>
    </div>
  );
  return (
    <>
      {table ? (
        <section>
          <div className="tools row">
            <input
              className="filter"
              type="search"
              maxLength={128}
              aria-label="筛选本帖回复"
              placeholder="筛选本帖回复"
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
            {filter && <small>{reading.matched} 条回复</small>}
          </div>
          <div className="table-view">
            <div className="view-row muted">
              <strong>成员 / 时间</strong>
              <strong>回复</strong>
            </div>
            {replies.map((row) => (
              <div key={row.id} className="view-row">
                {meta(row)}
                <div>
                  <div>{row.summary}</div>
                  <div className="row wrap">
                    {files.filter((f) => f.entry === row.id).map(frame)}
                    {[...sources(row.blocks)].map(([id, source]) => (
                      <Host source={source} key={id} />
                    ))}
                  </div>
                  <div className="row wrap">
                    {row.blocks.filter(reference).map((b) => (
                      <Chip item={links[b.data.target]} key={b.id} />
                    ))}
                  </div>
                </div>
                <button type="button" className="link" onClick={() => jump(row.id)}>
                  回到 #{row.seq}
                </button>
              </div>
            ))}
          </div>
          {!replies.length && (
            <p className="empty">{filter ? "没有匹配的回复，请换个关键词。" : "还没有回复。"}</p>
          )}
        </section>
      ) : (
        <section>
          {reading.withoutImages > 0 && (
            <p className="empty">
              {reading.withoutImages} 条回复没有图片。
              <button type="button" className="link" onClick={() => search("")}>
                查看讨论
              </button>
            </p>
          )}
          {!reading.count && <p className="empty">还没有图片。可在回复中添加。</p>}
          <div className="photos">
            {files.map((photo) => {
              const row = replies.find((row) => row.id === photo.entry);
              return (
                <figure key={photo.key}>
                  {frame(photo)}
                  <figcaption>
                    <div className="row wrap">
                      {row && meta(row)}
                      {photo.source && <Host source={photo.source} />}
                      <button className="link end" type="button" onClick={photo.jump}>
                        回到 #{photo.seq}
                      </button>
                    </div>
                    {photo.caption && <p>{photo.caption}</p>}
                  </figcaption>
                </figure>
              );
            })}
          </div>
        </section>
      )}
      {selected && files.some((file) => file.key === selected) && (
        <Viewer
          move={(file) => view(file.key ?? file.id)}
          selected={selected}
          files={files}
          close={() => view("")}
        />
      )}
    </>
  );
}
