import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Asset } from "../handles.ts";
import type { DriveItem } from "../records.ts";
import { call, useLoad } from "./api.ts";
import { ErrorText } from "./Controls.tsx";
import { spacePath } from "./ui.tsx";

export interface Picture extends Asset {
  drive?: DriveItem;
  key?: string;
  caption?: string;
  jump?: () => void;
  seq?: number;
}

export type Sequence = { files: Picture[]; index: number; move: (file: Picture) => void };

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

export function Glyph({ folder, image }: { folder: boolean; image?: boolean }) {
  return (
    <svg
      className={folder ? "glyph folder-glyph" : "glyph"}
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d={
          folder
            ? "M1.5 3h5L8 4.75h6.5V13h-13z"
            : image
              ? "M2 3h12v10H2zM2 11l3.2-3.2L8 10.6l2.2-2.2L14 12M5.5 6.2h.01"
              : "M4 1.5h5l3.5 4v9H4zM9 2v4h4"
        }
      />
    </svg>
  );
}

export function Folders({
  space,
  parent,
  open,
  omit,
  collapsed,
}: {
  space: string;
  parent?: string;
  open: (id?: string) => void;
  omit?: string;
  collapsed?: boolean;
}) {
  const list = useLoad("drive", { space, parent });
  if (collapsed) {
    if (list.error) return <ErrorText message={list.error} retry={list.reload} />;
    return (
      <small>
        {list.data
          ? ["网盘首页", ...list.data.path.map((folder) => folder.name)].join(" / ")
          : "正在读取位置…"}
      </small>
    );
  }
  return (
    <div>
      <div className="row wrap">
        <button className="link" type="button" onClick={() => open()}>
          网盘首页
        </button>
        {list.data?.path.map((folder) => (
          <span key={folder.id}>
            {" "}
            /{" "}
            <button type="button" className="link" onClick={() => open(folder.id)}>
              {folder.name}
            </button>
          </span>
        ))}
      </div>
      <ErrorText message={list.error} retry={list.reload} />
      <div className="picker folder-picker">
        {list.data?.items
          .filter((item) => item.kind === "folder" && item.id !== omit)
          .map((item) => (
            <button type="button" key={item.id} onClick={() => open(item.id)}>
              <Glyph folder />
              {item.name}
            </button>
          ))}
      </div>
    </div>
  );
}
