import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import type { Calls } from "../http.ts";
import { type Photo, pictures, reference, sources } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import { useLoad } from "./api.ts";
import { Dialog, ErrorText, Loading } from "./Controls.tsx";
import { Glyph } from "./Folders.tsx";
import { Byline } from "./Profiles.tsx";
import { stamp } from "./stamp.ts";
import {
  DriveLink,
  driveFile,
  driveHref,
  Preview,
  type Sequence,
  Thumb,
  Viewer,
} from "./Viewer.tsx";
import "./views.css";

function FolderContents({ item }: { item: DriveItem }) {
  const { data, error, reload } = useLoad("drive", { space: item.space, parent: item.id });
  return (
    <>
      {!data && !error && <Loading />}
      <ErrorText message={error} retry={reload} />
      {data &&
        (data.items.length ? (
          <ul className="folder-contents">
            {data.items.map((child) => (
              <li key={child.id} className="row">
                <Glyph folder={child.kind === "folder"} />
                {child.name}
              </li>
            ))}
          </ul>
        ) : (
          <p>文件夹为空。</p>
        ))}
    </>
  );
}

function Inspect({
  sequence,
  item,
  close,
  unavailable,
}: {
  item: DriveItem;
  close: () => void;
  unavailable: () => void;
  sequence?: Sequence;
}) {
  const { data, error, reload } = useLoad("links", { ids: [item.id] });
  const current = data?.[item.id];
  // A preview can see a rename or revocation before the Post's next foreground check.
  const changed = !!data && current?.version !== item.version;
  useEffect(() => {
    if (changed) window.dispatchEvent(new Event("hq-refresh"));
  }, [changed]);
  useEffect(() => {
    if (data && !current) unavailable();
  }, [current, data, unavailable]);
  if (data && !current) return null;
  const file = current && driveFile(current);
  return (
    <Dialog dismissOnOutside title={current?.name ?? "网盘预览"} close={close}>
      {file ? (
        <Preview
          current={{ ...sequence?.files[sequence.index], ...file, drive: current }}
          sequence={sequence}
          close={close}
        />
      ) : (
        <div className="stack">
          {!data && !error && <Loading label="正在读取网盘" />}
          <ErrorText message={error} retry={reload} />
          {current && <FolderContents item={current} />}
          <div className="row">
            {current && <a href={driveHref(current)}>在网盘中打开</a>}
            <button type="button" className="end" onClick={close}>
              关闭
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

export function Chip({ item }: { item?: DriveItem }) {
  if (!item) return <span className="muted">此内容不可用</span>;
  return <DriveReference item={item} key={item.id} />;
}

function DriveReference({ item }: { item: DriveItem }) {
  const [preview, setPreview] = useState<"open" | "missing">();
  if (preview === "missing") return <span className="muted">此内容不可用</span>;
  const folder = item.kind === "folder";
  return (
    <span className="drive-reference">
      <button
        type="button"
        aria-label={`预览${item.name}`}
        aria-haspopup="dialog"
        onClick={() => setPreview("open")}
      >
        <Glyph folder={folder} />
        {item.name}
      </button>
      <DriveLink item={item} />
      {preview === "open" && (
        <Inspect
          item={item}
          close={() => setPreview(undefined)}
          unavailable={() => setPreview("missing")}
        />
      )}
    </span>
  );
}

export function Host({ source, picture }: { source: URL; picture?: string }) {
  const parts: ReactNode[] = [];
  for (const [index, label] of source.host.split(".").entries()) {
    if (index) parts.push(".", <wbr key={index} />);
    parts.push(label);
  }
  return (
    <a
      className="host"
      aria-label={picture ? `${source.host}，${picture} 的来源` : source.host}
      title={source.href}
      target="_blank"
      rel="noreferrer"
      href={source.href}
    >
      <span>{parts}</span>
      <svg
        aria-hidden="true"
        width="13"
        height="13"
        viewBox="0 0 14 14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      >
        <path d="M3 11 11 3M4 3h7v7" />
      </svg>
    </a>
  );
}

export function Frame({ asset, open }: { asset: Photo; open: () => void }) {
  return (
    <button
      type="button"
      aria-label={`预览${asset.name}`}
      className="picture"
      title={asset.name}
      onClick={open}
    >
      <Thumb asset={asset} />
    </button>
  );
}

type Props = {
  table: boolean;
  reading: Calls["readPost"]["output"];
  jump: (id: string) => void;
  filter: string;
  progress: string;
  search: (value: string) => void;
};
export default function Visuals({ reading, table, jump, filter, progress, search }: Props) {
  const [selected, view] = useState("");
  const { assets, links, bylines } = reading;
  // A pending view change can still carry the previous discussion's group anchors.
  const replies = reading.replies.filter((row) => !row.unavailable);
  const groups = replies.map((row) => {
    const remaining = new Map(
      row.blocks.filter(reference).map((b) => [b.id, links[b.data.target]]),
    );
    const photos = pictures(row.blocks, assets, links).map((photo) => {
      const item = remaining.get(photo.key);
      remaining.delete(photo.key);
      return {
        ...photo,
        key: `${row.id}:${photo.key}`,
        seq: row.seq,
        jump: () => jump(row.id),
        drive: item,
      };
    });
    return { row, photos, remaining };
  });
  const files = groups.flatMap(({ photos }) => photos);
  const index = files.findIndex((file) => file.key === selected);
  const current = files[index];
  useLayoutEffect(() => {
    if (selected && !current) view("");
  }, [selected, current]);
  const close = () => view("");
  const move: Sequence["move"] = (file) => view(file.key ?? file.id);
  const frame = (photo: Photo) => (
    <Frame key={photo.key} asset={photo} open={() => view(photo.key)} />
  );
  const meta = (row: Entry) => (
    <div className="row meta wrap">
      <Byline id={row.author} author={bylines[row.author]} />
      <time className="time" dateTime={new Date(row.created).toISOString()}>
        {stamp(row.created)}
      </time>
    </div>
  );
  return (
    <>
      {table ? (
        <section>
          <div className="filter-line row">
            <input
              className="filter"
              type="search"
              maxLength={128}
              aria-label="筛选本帖回复"
              placeholder="筛选本帖回复"
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
            {(progress || filter) && (
              <small role="status">{progress || `${reading.matched} 条回复`}</small>
            )}
          </div>
          <table className="table-view" aria-label="本帖回复">
            <thead>
              <tr className="view-row muted">
                <th scope="col">成员与时间</th>
                <th scope="col">回复</th>
                <th scope="col">原文</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(({ row, photos, remaining }) => {
                const other = sources(row.blocks);
                for (const photo of photos) if (photo.sourceId) other.delete(photo.sourceId);
                return (
                  <tr key={row.id} className="view-row" id={`entry-${row.id}`} tabIndex={-1}>
                    <td>{meta(row)}</td>
                    <td>
                      <div>{row.summary}</div>
                      <div className="table-photos row wrap">
                        {photos.map((photo) =>
                          photo.source || photo.drive ? (
                            <figure className="row" key={photo.key}>
                              {frame(photo)}
                              <figcaption>
                                {photo.source && (
                                  <Host source={photo.source} picture={photo.name} />
                                )}
                                {photo.drive && <DriveLink item={photo.drive} />}
                              </figcaption>
                            </figure>
                          ) : (
                            frame(photo)
                          ),
                        )}
                        {[...other].map(([id, source]) => (
                          <Host source={source} key={id} />
                        ))}
                      </div>
                      <div className="row wrap">
                        {[...remaining].map(([id, item]) => (
                          <Chip item={item} key={id} />
                        ))}
                      </div>
                    </td>
                    <td>
                      <button type="button" className="link" onClick={() => jump(row.id)}>
                        回到 #{row.seq}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!progress && !replies.length && (
            <p className="empty">{filter ? "没有匹配的回复，请换个关键词。" : "还没有回复。"}</p>
          )}
        </section>
      ) : (
        <section>
          <div className="photos">
            {groups.map(({ row, photos }) =>
              photos.map((photo, index) => (
                <figure
                  key={photo.key}
                  id={index === 0 ? `entry-${row.id}` : undefined}
                  tabIndex={-1}
                >
                  {frame(photo)}
                  <figcaption>
                    <div className="row meta">
                      <Byline id={row.author} author={bylines[row.author]} />
                      {photo.drive && <DriveLink item={photo.drive} />}
                      <button className="link end" type="button" onClick={photo.jump}>
                        回到 #{photo.seq}
                      </button>
                    </div>
                    {photo.caption && <p>{photo.caption}</p>}
                    {photo.source && <Host source={photo.source} picture={photo.name} />}
                  </figcaption>
                </figure>
              )),
            )}
          </div>
          {(reading.withoutImages > 0 || !reading.count) && (
            <p className="empty">
              {reading.count ? `${reading.withoutImages} 条回复没有图片。` : "还没有图片。"}
              <button type="button" className="link" onClick={() => search("")}>
                查看讨论
              </button>
            </p>
          )}
        </section>
      )}
      {current &&
        (current.drive ? (
          <Inspect
            item={current.drive}
            close={close}
            unavailable={close}
            sequence={{ files, index, move }}
          />
        ) : (
          <Viewer files={files} selected={selected} move={move} close={close} />
        ))}
    </>
  );
}
