import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Asset } from "../handles.ts";
import type { DriveItem } from "../records.ts";
import { useLoad } from "./api.ts";
import { Dialog, ErrorText, Loading } from "./Controls.tsx";
import {
  DriveLink,
  driveFile,
  driveHref,
  Glyph,
  type Picture,
  type Sequence,
  useMedia,
} from "./media.tsx";
import { fileSize } from "./ui.tsx";
import "./viewer.css";

function Pdf({ url, asset }: { url: string; asset: Asset }) {
  const channel = useRef<MessagePort | undefined>(undefined);
  useEffect(() => () => channel.current?.close(), []);
  function connect(frame: HTMLIFrameElement) {
    channel.current?.close();
    const { port1, port2 } = new MessageChannel();
    channel.current = port1;
    port1.onmessage = async ({ data }) => {
      const { begin, end } = data;
      if (
        !Number.isSafeInteger(begin) ||
        !Number.isSafeInteger(end) ||
        begin < 0 ||
        begin >= end ||
        end > asset.bytes
      )
        return;
      try {
        const result = await fetch(url, {
          headers: { Range: `bytes=${begin}-${end - 1}` },
          credentials: "include",
        });
        if (result.status !== 206 && !(result.status === 200 && begin === 0 && end === asset.bytes))
          throw new Error();
        const buffer = await result.arrayBuffer();
        if (buffer.byteLength !== end - begin) throw new Error();
        port1.postMessage({ begin, buffer }, [buffer]);
      } catch {
        port1.postMessage({ begin });
      }
    };
    frame.contentWindow?.postMessage(asset.bytes, "*", [port2]);
  }
  return (
    <iframe
      className="original"
      title={asset.name}
      src={`${new URL(url).origin}/pdf.html`}
      sandbox="allow-scripts"
      onLoad={(e) => connect(e.currentTarget)}
    />
  );
}

function Full({ url, asset }: { url?: string; asset: Picture }) {
  const [state, set] = useState<"loading" | "ready" | "failed">("loading");
  if (asset.mime === "application/pdf") return url ? <Pdf url={url} asset={asset} /> : null;
  if (!asset.mime.startsWith("image/")) return <p>此格式暂不支持预览，请下载原件查看。</p>;
  if (state === "failed")
    return <ErrorText message="无法显示图片，请重试或下载原件。" retry={() => set("loading")} />;
  return (
    <>
      {state === "loading" && (
        <span className="image-loading" role="status" aria-label="正在加载图片">
          正在加载图片…
        </span>
      )}
      {url && (
        <img
          className="original"
          alt={asset.name}
          src={url}
          onLoad={() => set("ready")}
          onError={() => set("failed")}
        />
      )}
    </>
  );
}

export function Viewer({
  files,
  selected,
  move,
  close,
}: {
  files: Picture[];
  selected: string;
  move: (file: Picture) => void;
  close: () => void;
}) {
  const index = files.findIndex((a) => (a.key ?? a.id) === selected);
  const current = files[index];
  if (!current) return null;
  return (
    <Dialog
      dismissOnOutside
      title={
        current.mime.startsWith("image/")
          ? "图片预览"
          : current.mime === "application/pdf"
            ? "文件预览"
            : current.name
      }
      close={close}
    >
      <Preview current={current} sequence={{ files, index, move }} close={close} />
    </Dialog>
  );
}

export function Preview({
  current,
  expectedKind,
  sequence,
  close,
}: {
  current: Picture | undefined;
  expectedKind?: "image" | "pdf" | "file";
  sequence?: Sequence;
  close: () => void;
}) {
  const { origin, failed, repeat } = useMedia(!!current);
  const dismiss = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // Resolving a Reference replaces the temporary close button inside the open dialog.
    if (document.activeElement === document.body) dismiss.current?.focus({ preventScroll: true });
  }, []);
  const { files = [], index = 0, move } = sequence ?? {};
  const last = files.length - 1;
  useEffect(() => {
    if (!move || last < 1) return;
    const step = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" && index < last) move(files[index + 1]);
      if (e.key === "ArrowLeft" && index > 0) move(files[index - 1]);
    };
    window.addEventListener("keydown", step);
    return () => window.removeEventListener("keydown", step);
  }, [files, index, last, move]);
  const url = origin && current ? `${origin}/m/${current.id}` : undefined;
  const image = current ? current.mime.startsWith("image/") : expectedKind === "image";
  const pdf = current ? current.mime === "application/pdf" : expectedKind === "pdf";
  const downloadOnly = !image && !pdf;
  return (
    <div
      className={image ? "viewer lightbox" : downloadOnly ? "viewer download-only" : "viewer pdf"}
    >
      {!current &&
        (downloadOnly ? (
          <p className="download-loading" role="status">
            正在读取网盘…
          </p>
        ) : (
          <span className={pdf ? "pdf-loading" : "image-loading"} role="status">
            正在读取网盘…
          </span>
        ))}
      {current && !failed && <Full asset={current} url={url} key={current.id} />}
      <ErrorText message={failed ? "无法连接媒体服务，请重试。" : ""} retry={repeat} />
      <div className="viewer-tools row wrap">
        <div className="viewer-info">
          {current &&
            (downloadOnly ? (
              <small>{fileSize(current.bytes)}</small>
            ) : (
              <div className="viewer-label" key={current.key ?? current.id}>
                {current.caption ? (
                  <>
                    {current.caption}
                    <small>{current.name}</small>
                  </>
                ) : (
                  current.name
                )}
              </div>
            ))}
          {current?.drive && <DriveLink item={current.drive} />}
          {files.length > 1 && (
            <span className="time">
              {index + 1} / {files.length}
            </span>
          )}
        </div>
        {move && files.length > 1 && (
          <div className="viewer-arrows row">
            <button
              className="cap"
              type="button"
              aria-label="上一张"
              disabled={index === 0}
              onClick={() => move(files[index - 1])}
            >
              <svg
                aria-hidden="true"
                width="18"
                height="18"
                viewBox="0 0 18 18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d="M12 3 6 9l6 6" />
              </svg>
            </button>
            <button
              className="cap"
              type="button"
              aria-label="下一张"
              disabled={index === last}
              onClick={() => move(files[index + 1])}
            >
              <svg
                aria-hidden="true"
                width="18"
                height="18"
                viewBox="0 0 18 18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d="m6 3 6 6-6 6" />
              </svg>
            </button>
          </div>
        )}
        {url && current && (
          <a className="viewer-action" href={`${url}?download=1`} download={current.name}>
            下载原件
          </a>
        )}
        {current?.jump && (
          <button
            type="button"
            className="viewer-action viewer-jump"
            onClick={() => {
              close();
              current.jump?.();
            }}
          >
            回到 #{current.seq} 讨论
          </button>
        )}
        <button ref={dismiss} type="button" className="cap viewer-close" onClick={close}>
          关闭
        </button>
      </div>
    </div>
  );
}

function FolderContents({ item }: { item: DriveItem }) {
  const { data, error, reload } = useLoad("drive", { space: item.space, parent: item.id });
  return (
    <div className="folder-preview-body">
      {!data && !error && <Loading layout="folder" label="正在读取文件夹" />}
      <ErrorText message={error} retry={reload} />
      {data &&
        (data.items.length ? (
          <ul className="folder-contents">
            {data.items.map((child) => (
              <li key={child.id} className="row">
                <Glyph folder={child.kind === "folder"} image={child.mime?.startsWith("image/")} />
                <span>{child.name}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">文件夹为空。</p>
        ))}
    </div>
  );
}

export function Inspect({
  inDrive = false,
  sequence,
  item,
  close,
  unavailable,
}: {
  item: DriveItem;
  inDrive?: boolean;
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
  const isFolder = item.kind === "folder";
  const expectedKind =
    item.kind === "file"
      ? item.mime?.startsWith("image/")
        ? "image"
        : item.mime === "application/pdf"
          ? "pdf"
          : "file"
      : undefined;
  return (
    <Dialog dismissOnOutside title={current?.name ?? "网盘预览"} close={close}>
      {file || (!data && !error && expectedKind) ? (
        <Preview
          expectedKind={expectedKind}
          current={
            file
              ? {
                  ...sequence?.files[sequence.index],
                  ...file,
                  drive: inDrive ? undefined : current,
                }
              : undefined
          }
          sequence={sequence}
          close={close}
        />
      ) : (
        <div className="stack folder-preview">
          {!data && !error && (
            <div className="folder-preview-body">
              <Loading layout={isFolder ? "folder" : "compact"} label="正在读取网盘" />
            </div>
          )}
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
