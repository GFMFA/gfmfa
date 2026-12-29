import { useEffect, useReducer, useRef, useState } from "react";
import type { Attachment, Block, Inline, Prose } from "../content.ts";
import type { Asset } from "../handles.ts";
import { attachment, prose, sourceParagraphs } from "../projections.ts";
import { call } from "./api.ts";
import { ErrorText } from "./Controls.tsx";
import { hash, type Input, relay } from "./upload.ts";
import { Thumb } from "./Viewer.tsx";

export interface DraftFile {
  id: string;
  link: string;
  group?: string;
  inline?: boolean;
  name: string;
  bytes: number;
  image: boolean;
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
        caption: caption ?? "",
        link: source ?? crypto.randomUUID(),
        inline: !!source && !paired,
        source: paired?.url ?? "",
        group: paired?.group,
      },
    ];
  });
  return { uploads, block: blocks.filter(prose).find((part) => !labels.includes(part)) };
}

export function attached(
  files: DraftFile[],
  originals: Block[],
  assets: Record<string, Asset>,
): Block[] {
  const groups = new Map<string, Inline[]>();
  const added = crypto.randomUUID();
  const parts: Block[] = files.map((file): Attachment => {
    if (!file.handle) throw new Error("请先完成上传。");
    const data: Attachment["data"] = {
      handle: file.handle,
      caption: file.caption.trim() || undefined,
    };
    if (file.inline) data.source = file.link;
    if (file.source.trim()) {
      const group = file.group ?? added;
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
  const labels = sourceParagraphs(originals, assets);
  const replacements = new Map(parts.map((part) => [part.id, part]));
  const result: Block[] = [];
  for (const item of originals) {
    const updated = replacements.get(item.id);
    if (updated) result.push(updated);
    else if (
      !(attachment(item) && assets[item.data.handle]) &&
      !labels.some((label) => label.id === item.id)
    )
      result.push(item);
    replacements.delete(item.id);
  }
  return result.concat([...replacements.values()]);
}

function LocalPreview({ file }: { file: File }) {
  const [url, set] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(file);
    set(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? <img width="68" height="56" src={url} alt="" /> : null;
}

interface Props {
  assets: Record<string, Asset>;
  space: string;
  post?: string;
  photos: boolean;
  frozen: boolean;
  rows: DraftFile[];
  change: (rows: DraftFile[]) => void;
}

export default function Attachments({ assets, space, post, photos, frozen, rows, change }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const originals = useRef(new Map<string, File>());
  const sending = useRef(new Set<string>());
  const [, render] = useReducer((n) => n + 1, 0);
  const current = useRef(rows);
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
      const sha256 = await hash(file);
      if (
        row.name !== file.name ||
        row.bytes !== file.size ||
        (row.request && row.request.sha256 !== sha256)
      ) {
        throw new Error("文件不匹配，请重新选择原文件。");
      }
      originals.current.set(row.id, file);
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
      patch(row.id, { request, error: "" });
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
    update([...current.current, ...batch]);
    for (const [i, row] of batch.entries()) {
      if (current.current.some((r) => r.id === row.id)) await transfer(row, files[i]);
    }
  }
  return (
    <>
      {!frozen && (
        <div className="row wrap">
          <input
            hidden
            type="file"
            multiple
            ref={input}
            accept={photos ? "image/jpeg,image/png,image/webp,image/gif,image/avif" : undefined}
            aria-label={photos ? "添加图片" : "添加附件"}
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              if (files.length) void add(files);
            }}
          />
          <button className="cap" type="button" onClick={() => input.current?.click()}>
            {photos ? "添加图片" : "添加附件"}
          </button>
        </div>
      )}
      {rows.map((row) => {
        const busy = sending.current.has(row.id);
        const file = originals.current.get(row.id);
        return (
          <div key={row.id} className="draft-file">
            <div className="row wrap">
              {row.image && file && <LocalPreview file={file} />}
              {row.image && !file && row.handle && assets[row.handle] && (
                <Thumb asset={assets[row.handle]} />
              )}
              <span className="grow">{row.name}</span>
              {!row.handle && <small>{Math.floor((row.offset * 100) / row.bytes) || 0}%</small>}
              {!frozen &&
                !row.handle &&
                !busy &&
                (file ? (
                  <button type="button" className="link" onClick={() => void transfer(row, file)}>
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
                        if (file) void transfer(row, file);
                      }}
                    />
                  </label>
                ))}
              {!frozen && (
                <button
                  type="button"
                  aria-label={`移除${row.name}`}
                  onClick={() => {
                    originals.current.delete(row.id);
                    update(current.current.filter((item) => item.id !== row.id));
                  }}
                >
                  移除
                </button>
              )}
            </div>
            {!row.handle && (
              <progress max={row.bytes || 1} value={row.offset} aria-label={row.name} />
            )}
            <ErrorText message={row.error} />
            <div className="row wrap">
              <label className="grow">
                {row.image ? "图片说明" : "附件说明"}
                <input
                  maxLength={1000}
                  placeholder="选填"
                  readOnly={frozen}
                  value={row.caption}
                  onChange={(e) => patch(row.id, { caption: e.target.value })}
                />
              </label>
              {row.image && !row.inline && (photos || row.group || row.source) && (
                <label className="grow">
                  来源网址
                  <input
                    type="url"
                    inputMode="url"
                    maxLength={4096}
                    placeholder="https://"
                    readOnly={frozen}
                    value={row.source}
                    onChange={(e) => patch(row.id, { source: e.target.value })}
                  />
                </label>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
