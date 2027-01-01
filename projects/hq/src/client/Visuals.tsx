import {
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Asset } from "../handles.ts";
import type { Calls } from "../http.ts";
import { type Photo, pictures, reference, sources } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import { DriveLink, Glyph, type Picture, Thumb } from "./media.tsx";
import { Inspect, Viewer } from "./Page.tsx";
import { Byline } from "./Profiles.tsx";
import { Icon, stamp } from "./ui.tsx";

export function Chip({ item }: { item?: DriveItem }) {
  if (!item) return <span className="muted">此内容不可用</span>;
  return <DriveReference item={item} key={item.id} />;
}

function DriveReference({ item }: { item: DriveItem }) {
  const [preview, setPreview] = useState<"open" | { missingVersion: number }>();
  if (preview && preview !== "open" && preview.missingVersion === item.version)
    return <span className="muted">此内容不可用</span>;
  const folder = item.kind === "folder";
  return (
    <span className={folder ? "drive-reference is-folder" : "drive-reference"}>
      <button
        type="button"
        aria-label={`预览${item.name}`}
        aria-haspopup="dialog"
        onClick={() => setPreview("open")}
      >
        <Glyph folder={folder} image={item.mime?.startsWith("image/")} />
        <span>{item.name}</span>
      </button>
      <DriveLink item={item} />
      {preview === "open" && (
        <Inspect
          item={item}
          close={() => setPreview(undefined)}
          unavailable={() => setPreview({ missingVersion: item.version })}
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
      <Icon d="M3 11 11 3M4 3h7v7" size={13} view={14} width={1.3} />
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

export type FilterInput = "typing" | "composing";

function filterInput(event: Event): FilterInput | undefined {
  if (!(event instanceof InputEvent)) return;
  if (event.isComposing) return "composing";
  if (event.inputType === "insertFromPaste" || (event.data?.length ?? 0) > 1) return;
  return "typing";
}

type Props = {
  table: boolean;
  reading: Calls["readPost"]["output"];
  jump: (id: string) => void;
  filter: string | undefined;
  progress: string;
  search: (value: string, editing?: FilterInput) => void;
};
function TableFilter({ filter, search }: Pick<Props, "filter" | "search">) {
  const [draft, edit] = useState("");
  return (
    <input
      className="filter"
      type="search"
      maxLength={128}
      aria-label="筛选本帖回复"
      placeholder="筛选本帖回复"
      value={filter ?? draft}
      onChange={(e) => {
        edit(e.target.value);
        search(e.target.value, filterInput(e.nativeEvent));
      }}
      onCompositionEnd={(e) => search(e.currentTarget.value)}
    />
  );
}

export default function Visuals({ reading, table, jump, filter, progress, search }: Props) {
  const view = useRef<(key: string) => void>(null);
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
  const frame = (photo: Photo) => (
    <Frame key={photo.key} asset={photo} open={() => view.current?.(photo.key)} />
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
            <TableFilter filter={filter} search={search} />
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
            <p className="empty">
              {filter ? "没有匹配的回复。" : "还没有回复。"}
              {filter && (
                <button type="button" className="link" onClick={() => search("")}>
                  清除筛选
                </button>
              )}
            </p>
          )}
        </section>
      ) : (
        <section>
          <div className="photos">
            {groups.map(({ row, photos }) =>
              photos.map((photo, index) => (
                <figure
                  className="object-card gallery-card"
                  key={photo.key}
                  id={index === 0 ? `entry-${row.id}` : undefined}
                  tabIndex={-1}
                >
                  {frame(photo)}
                  <figcaption className="object-footer">
                    <div className="row meta">
                      <Byline id={row.author} author={bylines[row.author]} />
                      {photo.drive && <DriveLink item={photo.drive} />}
                      <button className="link end" type="button" onClick={photo.jump}>
                        回到 #{photo.seq}
                      </button>
                    </div>
                    {photo.caption && <p className="object-caption">{photo.caption}</p>}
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
      <PostViewer ref={view} photos={files} />
    </>
  );
}

export function PostViewer({
  ref,
  photos,
  assets,
}: {
  ref: Ref<(key: string) => void>;
  photos: Picture[];
  assets?: Record<string, Asset>;
}) {
  // Page locally, resolving only the selection key against the latest Post.
  const [selected, view] = useState("");
  useImperativeHandle(ref, () => view, []);
  const asset = assets?.[selected];
  const files: Picture[] = asset && !asset.mime.startsWith("image/") ? [asset] : photos;
  const index = selected ? files.findIndex((file) => (file.key ?? file.id) === selected) : -1;
  const current = files[index];
  useLayoutEffect(() => {
    if (selected && !current) view("");
  }, [selected, current]);
  if (!current) return null;
  const close = () => view("");
  const move = (file: Picture) => view(file.key ?? file.id);
  return current.drive ? (
    <Inspect
      item={current.drive}
      close={close}
      unavailable={close}
      sequence={{ files, index, move }}
    />
  ) : (
    <Viewer files={files} selected={selected} move={move} close={close} />
  );
}
