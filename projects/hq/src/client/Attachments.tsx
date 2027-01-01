import {
  memo,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { Attachment, Block, Inline, Prose } from "../content.ts";
import type { Asset } from "../handles.ts";
import { mediaType } from "../media-type.ts";
import { attachment, sourceParagraphs } from "../projections.ts";
import { call } from "./api.ts";
import { ErrorText } from "./Controls.tsx";
import { Thumb, useVisible } from "./media.tsx";
import { Icon } from "./ui.tsx";
import { hash, type Input, relay } from "./upload.ts";

export interface DraftFile {
  id: string;
  link: string;
  group?: string;
  inline?: boolean;
  name: string;
  bytes: number;
  image: boolean;
  mime?: string;
  preview?: string;
  caption: string;
  source: string;
  request?: Input;
  started?: boolean;
  handle?: string;
  offset: number;
  error?: string;
}

export function existingFiles(blocks: Block[], assets: Record<string, Asset>) {
  const labels = sourceParagraphs(blocks, assets);
  const groups = new Map<string, { url: string; group: string }>();
  for (const block of labels) {
    for (const line of block.data)
      if ("content" in line) {
        for (const item of line.content)
          if (item.kind === "web") groups.set(item.id, { url: item.url, group: block.id });
      }
  }
  const uploads: DraftFile[] = blocks.filter(attachment).flatMap((part) => {
    const { handle, caption, source } = part.data;
    const asset = assets[handle];
    if (!asset) return [];
    const paired = source ? groups.get(source) : undefined;
    return [
      {
        id: part.id,
        handle,
        name: asset.name,
        bytes: asset.bytes,
        offset: asset.bytes,
        image: asset.mime.startsWith("image/"),
        mime: asset.mime,
        caption: caption ?? "",
        link: source ?? crypto.randomUUID(),
        inline: !!source && !paired,
        source: paired?.url ?? "",
        group: paired?.group,
      },
    ];
  });
  return uploads;
}

// A pending file occupies its final position before it has a usable handle.
export type Part = Block | { id: string; upload: true } | { id: string; sourceGroup: true };
export function attached(
  files: DraftFile[],
  originals: Part[],
  assets: Record<string, Asset>,
  sourceGroup: string,
): Block[] {
  const groups = new Map<string, Inline[]>();
  const parts: Block[] = files.map((file): Attachment => {
    if (!file.handle) throw new Error("请先完成上传。");
    const data: Attachment["data"] = {
      handle: file.handle,
      caption: file.caption.trim() || undefined,
    };
    if (file.inline) data.source = file.link;
    if (file.source.trim()) {
      const group = file.group ?? sourceGroup;
      const sources = groups.get(group) ?? [];
      groups.set(group, sources);
      const url = URL.parse(file.source.trim());
      if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
        throw new Error(`请为“${file.name}”填写不含登录信息的 HTTP 或 HTTPS 网址。`);
      data.source = file.link;
      if (sources.length) sources.push({ kind: "text", text: "　" });
      sources.push({ kind: "web", id: file.link, url: url.href, label: url.host });
    }
    return { type: "attachment", schemaVersion: 1, id: file.id, data };
  });
  for (const [id, content] of groups) {
    const links: Prose = {
      type: "prose",
      id,
      schemaVersion: 1,
      data: [{ kind: "paragraph", content }],
    };
    parts.push(links);
  }
  const replacements = new Map(parts.map((part) => [part.id, part]));
  const result: Block[] = [];
  for (const item of originals) {
    const updated = replacements.get(item.id);
    if (updated) result.push(updated);
    else if ("type" in item && !(attachment(item) && assets[item.data.handle])) result.push(item);
    replacements.delete(item.id);
  }
  return result.concat([...replacements.values()]);
}

// Keep a small, disposable copy with this device's draft. A staged upload
// doesn't grant media access until the member publishes it.
async function thumbnail(file: File) {
  const image = await createImageBitmap(file);
  try {
    const shrink = Math.min(1, 384 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * shrink));
    canvas.height = Math.max(1, Math.round(image.height * shrink));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/webp", 0.76);
    if (url.length < 64000) return url;
  } finally {
    image.close();
  }
}

function Picture({ src, name }: { src: string; name: string }) {
  const [failed, fail] = useState(false);
  if (failed) return <small role="status">无法预览图片</small>;
  return <img width="68" height="56" src={src} alt={name} onError={() => fail(true)} />;
}

function LocalPreview({ file }: { file: File }) {
  const { ref, visible } = useVisible<HTMLSpanElement>();
  const [url, set] = useState("");
  useEffect(() => {
    if (!visible) return;
    const src = URL.createObjectURL(file);
    set(src);
    return () => URL.revokeObjectURL(src);
  }, [file, visible]);
  return url ? (
    <Picture src={url} name={file.name} key={url} />
  ) : (
    <span
      ref={ref}
      aria-hidden="true"
      className="thumb-placeholder"
      style={{ placeSelf: "stretch" }}
    />
  );
}

interface Props {
  assets: Record<string, Asset>;
  space: string;
  post?: string;
  expandSource: boolean;
  frozen: boolean;
  rows: DraftFile[];
  removed?: string;
  remove: (id: string) => void;
  change: (rows: DraftFile[]) => void;
}

export type AttachmentState = ReturnType<typeof useAttachments>;

export function useAttachments({
  assets,
  space,
  post,
  expandSource,
  frozen,
  rows,
  change,
  removed,
  remove,
}: Props) {
  const [withSource, expand] = useState(() => new Set<string>());
  const input = useRef<HTMLInputElement>(null);
  const originals = useRef(new Map<string, File>());
  const sending = useRef(new Set<string>());
  const verified = useRef(new WeakMap<File, Input>());
  const [, render] = useReducer((n) => n + 1, 0);
  const current = useRef(rows);
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  useLayoutEffect(() => {
    const discarded = removed && originals.current.get(removed);
    if (discarded) verified.current.delete(discarded);
    current.current = rows;
    for (const id of originals.current.keys())
      if (id !== removed && !byId.has(id)) originals.current.delete(id);
  }, [rows, removed, byId]);
  function update(next: DraftFile[]) {
    current.current = next;
    change(next);
  }
  function patch(id: string, fields: Partial<DraftFile>) {
    update(current.current.map((row) => (row.id === id ? { ...row, ...fields } : row)));
  }
  async function transfer(row: DraftFile, file: File) {
    if (sending.current.has(row.id)) return;
    sending.current.add(row.id);
    render();
    try {
      // A restored request alone cannot vouch for a reselected file. A failed read
      // must also leave the next attempt without a reusable checksum.
      const previous = verified.current.get(file);
      verified.current.delete(file);
      const [sha256, header] = await Promise.all([
        previous?.id === row.id && previous === row.request ? previous.sha256 : hash(file),
        file.slice(0, 64).arrayBuffer(),
      ]);
      const mime = mediaType(new Uint8Array(header));
      const image = mime.startsWith("image/");
      if (
        row.name !== file.name ||
        row.bytes !== file.size ||
        (row.request && row.request.sha256 !== sha256)
      ) {
        throw new Error("文件不匹配，请重新选择原文件。");
      }
      originals.current.set(row.id, file);
      if (image && !row.preview) {
        void thumbnail(file).then(
          (preview) => {
            if (preview) patch(row.id, { preview });
          },
          () => {}, // Decode failures must not interrupt an upload.
        );
      }
      const request: Input = {
        id: row.id,
        batch: row.id,
        space,
        post,
        name: file.name,
        kind: "attachment",
        bytes: file.size,
        sha256,
      };
      verified.current.set(file, request);
      patch(row.id, { request, image, mime, error: "" });
      const initial = await call(row.started ? "resume" : "begin", request);
      patch(row.id, { started: true, offset: initial.offset });
      const result = await relay(file, initial, (offset) => patch(row.id, { offset }));
      patch(row.id, { handle: result.handle, offset: result.bytes });
    } catch (e) {
      patch(row.id, { error: (e as Error).message });
    } finally {
      sending.current.delete(row.id);
      render();
    }
  }
  async function add(files: File[]) {
    const batch = files.map((file) => ({
      id: crypto.randomUUID(),
      link: crypto.randomUUID(),
      name: file.name,
      bytes: file.size,
      image: /^image\/(png|jpeg|webp|gif|avif)$/.test(file.type),
      source: "",
      caption: "",
      offset: 0,
    }));
    for (const [i, row] of batch.entries()) originals.current.set(row.id, files[i]);
    update([...current.current, ...batch]);
    for (const [i, row] of batch.entries()) {
      if (current.current.some((r) => r.id === row.id)) await transfer(row, files[i]);
    }
  }
  const choose = !frozen && (
    <div className="row wrap">
      <input
        hidden
        type="file"
        multiple
        ref={input}
        aria-label="添加附件"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          if (files.length) void add(files);
        }}
      />
      <button className="link" type="button" onClick={() => input.current?.click()}>
        <Icon
          d="M15.5 8l-7 7a4.2 4.2 0 0 1-6-6L9 2.5a3 3 0 0 1 4.2 4.2L7 13a1.65 1.65 0 0 1-2.3-2.3l5.5-5.5"
          size={16}
          view={18}
          width={1.55}
          round
        />
        添加附件
      </button>
    </div>
  );
  function addSource(id: string) {
    expand((ids) => new Set(ids).add(id));
  }

  // Keep event handlers current even when an unchanged row skips a render.
  const actions = useRef({ patch, transfer, remove, addSource });
  useLayoutEffect(() => {
    actions.current = { patch, transfer, remove, addSource };
  });

  function preview(id: string) {
    const row = byId.get(id);
    return row ? (
      <AttachmentRow
        key={id}
        row={row}
        file={originals.current.get(id)}
        asset={row.handle ? assets[row.handle] : undefined}
        busy={sending.current.has(id)}
        frozen={frozen}
        expandSource={expandSource || withSource.has(id)}
        actions={actions}
      />
    ) : null;
  }
  return {
    choose,
    preview,
    add,
    picture: (row: DraftFile) =>
      picture(row, originals.current.get(row.id), row.handle ? assets[row.handle] : undefined),
  };
}

function picture(row: DraftFile, file?: File, asset?: Asset) {
  if (file) return <LocalPreview file={file} />;
  if (asset) return <Thumb asset={asset} />;
  if (row.preview && /^data:image\/(webp|png);base64,/.test(row.preview))
    return <Picture src={row.preview} name={row.name} />;
  return <small>暂无预览</small>;
}

const AttachmentRow = memo(function AttachmentRow({
  row,
  file,
  asset,
  busy,
  frozen,
  expandSource,
  actions,
}: {
  row: DraftFile;
  file?: File;
  asset?: Asset;
  busy: boolean;
  frozen: boolean;
  expandSource: boolean;
  actions: RefObject<{
    patch: (id: string, fields: Partial<DraftFile>) => void;
    transfer: (row: DraftFile, file: File) => Promise<void>;
    remove: Props["remove"];
    addSource: (id: string) => void;
  }>;
}) {
  return (
    <div className="draft-file">
      {row.image && <div className="draft-photo">{picture(row, file, asset)}</div>}
      <div className="draft-details">
        <div className="row wrap">
          <span className="grow">{row.name}</span>
          {!row.handle && <small>{Math.floor((row.offset * 100) / row.bytes) || 0}%</small>}
          {!frozen &&
            !row.handle &&
            !busy &&
            (file ? (
              <button
                type="button"
                className="link"
                onClick={() => void actions.current.transfer(row, file)}
              >
                重试上传
              </button>
            ) : (
              <label>
                继续上传
                <input
                  type="file"
                  aria-label={`重新选择${row.name}`}
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = "";
                    if (file) void actions.current.transfer(row, file);
                  }}
                />
              </label>
            ))}
          {!frozen && (
            <button
              type="button"
              aria-label={`移除${row.name}`}
              title="移除"
              onClick={() => actions.current.remove(row.id)}
            >
              <Icon d="M3 3l10 10M3 13L13 3" round />
            </button>
          )}
        </div>
        {!row.handle && <progress max={row.bytes || 1} value={row.offset} aria-label={row.name} />}
        <ErrorText message={row.error} />
        <input
          maxLength={1000}
          aria-label={row.image ? "图片说明" : "附件说明"}
          placeholder={row.image ? "图片说明" : "附件说明"}
          readOnly={frozen}
          value={row.caption}
          onChange={(e) => actions.current.patch(row.id, { caption: e.target.value })}
        />
        {row.image &&
          !row.inline &&
          (expandSource || row.group || row.source ? (
            <input
              aria-label="来源网址"
              type="url"
              inputMode="url"
              maxLength={4096}
              placeholder="来源网址"
              readOnly={frozen}
              value={row.source}
              onChange={(e) => actions.current.patch(row.id, { source: e.target.value })}
            />
          ) : (
            !frozen && (
              <button
                type="button"
                className="link source-action"
                onClick={() => actions.current.addSource(row.id)}
              >
                添加来源
              </button>
            )
          ))}
      </div>
    </div>
  );
});
