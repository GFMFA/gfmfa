import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Asset } from "../handles.ts";
import type { DriveItem } from "../records.ts";
import { call } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { fileSize } from "./file-size.ts";
import { spacePath } from "./scope.ts";
import "./viewer.css";

let session: Promise<string> | undefined;
let expires = 0;

async function establish() {
  const { code, origin } = await call("mediaCode", {});
  const result = await fetch(`${origin}/exchange`, {
    method: "POST",
    body: code,
    credentials: "include",
    redirect: "error",
  });
  if (!result.ok) throw new Error("媒体暂时不可用，请重试。");
  return origin;
}

function mediaOrigin(reconnect: boolean) {
  if (reconnect) session = undefined;
  if (!session || Date.now() > expires) {
    expires = Date.now() + 23 * 3600000;
    session = establish().catch((error) => {
      session = undefined;
      throw error;
    });
  }
  return session;
}

const targets = new WeakMap<Element, () => void>();
const viewport = new IntersectionObserver(
  (entries, observer) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      targets.get(target)?.();
    }
  },
  // A short lead helps while scrolling. A full row can fetch several original images.
  { rootMargin: "0px 0px 48px" },
);

export function useVisible<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, show] = useState(false);
  useEffect(() => {
    const target = ref.current;
    if (!target) return;
    targets.set(target, () => show(true));
    viewport.observe(target);
    return () => {
      targets.delete(target);
      viewport.unobserve(target);
    };
  }, []);
  return { ref, visible };
}

export function useMedia(enabled = true) {
  const [origin, set] = useState("");
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    mediaOrigin(attempt > 0).then(
      (url) => {
        if (current) set(url);
      },
      () => {
        if (current) fail(true);
      },
    );
    return () => {
      current = false;
    };
  }, [attempt, enabled]);
  return {
    origin,
    failed,
    repeat: () => {
      fail(false);
      retry((v) => v + 1);
    },
  };
}

type ThumbnailProps = { asset: Asset; fallback?: ReactNode };

export function Thumb(props: ThumbnailProps) {
  return <Thumbnail key={props.asset.id} {...props} />;
}

function Thumbnail({ asset, fallback }: ThumbnailProps) {
  const { ref, visible } = useVisible<HTMLSpanElement>();
  const { origin, failed } = useMedia(visible);
  const [broken, hide] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (broken || failed) return fallback ?? <span className="muted">暂无预览</span>;
  return origin ? (
    <img
      ref={(el) => {
        if (el?.complete && el.naturalWidth > 0 && !loaded) setLoaded(true);
      }}
      alt={asset.name}
      decoding="async"
      fetchPriority="high"
      data-pending={loaded ? undefined : "1"}
      src={`${origin}/m/${asset.id}?thumb=1`}
      onLoad={() => setLoaded(true)}
      onError={() => hide(true)}
    />
  ) : (
    <span
      ref={ref}
      aria-hidden="true"
      className="thumb-placeholder"
      style={{ placeSelf: "stretch" }}
    />
  );
}

export function driveFile(item: DriveItem): Asset | undefined {
  if (item.handle && item.mime)
    return { id: item.handle, mime: item.mime, bytes: item.bytes ?? 0, name: item.name };
}

export function driveHref(item: DriveItem) {
  return `${spacePath(item.space)}?tab=drive&${item.kind === "folder" ? "folder=" : "item="}${item.id}`;
}
export function DriveLink({ item }: { item: DriveItem }) {
  return (
    <a
      className="drive-link"
      href={driveHref(item)}
      aria-label={`在网盘中打开${item.name}`}
      title="在网盘中打开"
    >
      网盘
      <svg
        width="12"
        height="12"
        aria-hidden="true"
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      >
        <path d="m4 2 4 4-4 4" />
      </svg>
    </a>
  );
}

export interface Picture extends Asset {
  drive?: DriveItem;
  key?: string;
  caption?: string;
  jump?: () => void;
  seq?: number;
}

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

export type Sequence = { files: Picture[]; index: number; move: (file: Picture) => void };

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
