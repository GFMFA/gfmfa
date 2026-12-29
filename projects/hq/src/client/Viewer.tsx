import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Asset } from "../handles.ts";
import { call } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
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

export function useMedia() {
  const [origin, set] = useState("");
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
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
  }, [attempt]);
  return {
    origin,
    failed,
    repeat: () => {
      fail(false);
      retry((v) => v + 1);
    },
  };
}

export function Thumb({ asset, fallback }: { asset: Asset; fallback?: ReactNode }) {
  const { origin, failed } = useMedia();
  const [broken, hide] = useState(false);
  if (broken || failed) return fallback ?? <span className="muted">暂无预览</span>;
  return origin ? (
    <img
      alt={asset.name}
      decoding="async"
      loading="lazy"
      src={`${origin}/m/${asset.id}?thumb=1`}
      onError={() => hide(true)}
    />
  ) : null;
}

export interface Picture extends Asset {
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

function Full({ url, asset }: { url: string; asset: Picture }) {
  const [error, set] = useState(false);
  if (asset.mime === "application/pdf") return <Pdf url={url} asset={asset} />;
  if (!asset.mime.startsWith("image/")) return <p>此格式暂不支持预览，请下载原件查看。</p>;
  if (error)
    return <ErrorText message="无法显示图片，请重试或下载原件。" retry={() => set(false)} />;
  return <img className="original" alt={asset.name} src={url} onError={() => set(true)} />;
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
  const { origin, failed, repeat } = useMedia();
  const index = files.findIndex((a) => (a.key ?? a.id) === selected);
  const current = files[index];
  const last = files.length - 1;
  useEffect(() => {
    function step(e: KeyboardEvent) {
      if (e.key === "ArrowRight" && index < last) move(files[index + 1]);
      if (e.key === "ArrowLeft" && index > 0) move(files[index - 1]);
    }
    window.addEventListener("keydown", step);
    return () => window.removeEventListener("keydown", step);
  }, [files, index, last, move]);
  if (!current) return null;
  const url = `${origin}/m/${current.id}`;
  return (
    <Dialog title={current.mime.startsWith("image/") ? "图片预览" : "文件预览"} close={close}>
      <div className="viewer">
        {origin && <Full asset={current} url={url} key={url} />}
        <ErrorText message={failed ? "无法连接媒体服务，请重试。" : ""} retry={repeat} />
        <div className="row wrap">
          <div className="viewer-info">
            {files.length > 1 && (
              <span className="time">
                {index + 1} / {files.length}
              </span>
            )}
            <small className="grow">
              {current.name}
              {current.caption && ` · ${current.caption}`}
            </small>
          </div>
          {files.length > 1 && (
            <div className="viewer-arrows row">
              <button
                className="cap"
                type="button"
                aria-label="上一张"
                disabled={index === 0}
                onClick={() => move(files[index - 1])}
              >
                ←
              </button>
              <button
                className="cap"
                type="button"
                aria-label="下一张"
                disabled={index === last}
                onClick={() => move(files[index + 1])}
              >
                →
              </button>
            </div>
          )}
          {origin && (
            <a href={`${url}?download=1`} download={current.name}>
              下载原件
            </a>
          )}
          {current.jump && (
            <button
              type="button"
              className="link"
              onClick={() => {
                close();
                current.jump?.();
              }}
            >
              回到 #{current.seq} 讨论
            </button>
          )}
          <button type="button" className="cap" onClick={close}>
            关闭
          </button>
        </div>
      </div>
    </Dialog>
  );
}
