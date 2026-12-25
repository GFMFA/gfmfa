import { Check, Download, Paperclip } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type Directory, Loading, run, t } from "./shared.tsx";

export type FolderOption = {
  id: string;
  name: string;
};

export async function uploadAsset(file: File, progress: (n: number) => void) {
  const { id } = await api<{ id: string }>("/uploads", {
    name: file.name,
    mime: file.type || "application/octet-stream",
    size: file.size,
  });
  const path = `/uploads/${id}`;
  let offset = 0;
  let retries = 0;
  while (offset < file.size) {
    const end = Math.min(file.size, offset + 8388608);
    const chunk = file.slice(offset, end);
    let next = offset;
    try {
      const r = await fetch(path, {
        method: "PUT",
        headers: { "Content-Range": `bytes ${offset}-${end - 1}/${file.size}` },
        body: chunk,
      });
      if (r.status === 429 || r.status === 403) {
        throw new RangeError(t("Limit reached. Check storage or try later"));
      }
      if (!r.ok) throw Error();
      next = (await r.json<{ offset: number }>()).offset;
    } catch (error) {
      if (error instanceof RangeError) throw error;
      next = (await api<{ offset: number }>(path, {})).offset;
    }
    if (next <= offset && ++retries > 3) throw Error(t("Upload stalled. Try again"));
    if (next > offset) retries = 0;
    offset = next;
    progress(Math.round((100 * offset) / file.size));
  }
  return id;
}

export function Upload({
  done,
  accept,
  primary = false,
}: {
  done: (id: string, file: File) => void;
  accept?: string;
  primary?: boolean;
}) {
  const [progress, set] = useState<number>();
  return (
    <label className={primary ? "upload primary" : "upload"}>
      <Paperclip size={16} />
      {progress === undefined ? t("Upload") : `${progress}%`}
      <input
        type="file"
        accept={accept}
        disabled={progress !== undefined}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          event.target.value = "";
          run(async () => {
            set(0);
            try {
              done(await uploadAsset(file, set), file);
            } finally {
              set(undefined);
            }
          });
        }}
      />
    </label>
  );
}

export function assetLink(id: string, file: File) {
  return `[${file.name.replace(/[[\]\\\n\r]/g, "_")} (${file.size} B)](${location.origin}/assets/${id})`;
}

export function Editor({
  initial = "",
  name = "body",
  label = t("Body"),
  required = true,
  people,
}: {
  initial?: string;
  name?: string;
  label?: string;
  required?: boolean;
  people?: Directory;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [busy, set] = useState(false);

  function insert(value: string) {
    const area = ref.current;
    if (!area) return;
    area.setRangeText(value, area.selectionStart, area.selectionEnd, "end");
    area.dispatchEvent(new Event("input", { bubbles: true }));
    area.focus();
  }

  function attach(id: string, file: File) {
    insert(assetLink(id, file));
  }

  return (
    <div>
      <label>
        {label}
        <textarea
          ref={ref}
          name={name}
          required={required}
          defaultValue={initial}
          onPaste={(event) => {
            const file = event.clipboardData.files[0];
            if (file) {
              event.preventDefault();
              run(async () => {
                set(true);
                try {
                  attach(await uploadAsset(file, () => {}), file);
                } finally {
                  set(false);
                }
              });
            }
          }}
        />
      </label>
      <div className="row">
        <Upload done={attach} />
        {busy && <Loading inline />}
        <select
          aria-label={t("Mention")}
          value=""
          onChange={(e) => {
            if (e.target.value) insert(`@[${e.target.value}] `);
          }}
        >
          <option value="">{t("Mention")}</option>
          {people?.members.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

const VISUAL_HINT = /\.(png|jpe?g|webp|gif|avif|mp4|webm)(?:\s|\(|$)/i;
const PDF_HINT = /\.pdf(?:\s|\(|$)/i;
const AUDIO_HINT = /\.(ogg|mp3|wav|m4a)(?:\s|\(|$)/i;

function placeholderClass(name: string) {
  if (PDF_HINT.test(name)) return "sk media-placeholder media-placeholder-pdf";
  if (AUDIO_HINT.test(name)) return "sk media-placeholder media-placeholder-audio";
  if (VISUAL_HINT.test(name)) return "sk media-placeholder";
  return "";
}

export function Media({
  src,
  name,
  mime,
  assetId,
  writableFolders,
  actionLabel,
}: {
  src: string;
  name: string;
  mime?: string;
  assetId?: string;
  writableFolders?: FolderOption[];
  actionLabel?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [type, set] = useState(mime ?? "");
  const [cataloged, setCataloged] = useState(false);

  useEffect(() => {
    if (mime) {
      set(mime);
      return;
    }
    let active = true;
    fetch(src, { headers: { Range: "bytes=0-0" } })
      .then(async (r) => {
        await r.body?.cancel();
        if (active) set(r.ok ? r.headers.get("content-type") || "unknown" : "unknown");
      })
      .catch(() => {
        if (active) set("unknown");
      });
    return () => {
      active = false;
    };
  }, [src, mime]);

  const pendingClass = !type ? placeholderClass(name) : "";
  return (
    <span className="preview">
      {pendingClass && <span className={pendingClass} aria-hidden="true" />}
      {type.startsWith("image/") && (
        <>
          <button
            className="preview-trigger"
            type="button"
            onClick={() => dialog.current?.showModal()}
          >
            <img src={src} alt={name} />
          </button>
          <dialog ref={dialog}>
            <button type="button" onClick={() => dialog.current?.close()}>
              <img src={src} alt={name} />
            </button>
          </dialog>
        </>
      )}
      {type.startsWith("audio/") && (
        <audio controls src={src}>
          <track kind="captions" />
        </audio>
      )}
      {type.startsWith("video/") && (
        <video controls src={src}>
          <track kind="captions" />
        </video>
      )}
      {type === "application/pdf" && <iframe title={name} src={src} />}
      <span className="row" style={{ margin: 0 }}>
        <a className="preview-link" href={`${src}?download`} download={name}>
          <Download size={15} />
          {actionLabel ?? name}
        </a>
        {assetId && writableFolders && writableFolders.length > 0 && (
          <>
            <select
              aria-label={t("Catalog to folder")}
              value=""
              onChange={(e) => {
                const folderId = e.target.value;
                if (!folderId) return;
                run(async () => {
                  await api("/library/entries", { assetId, folderId });
                  setCataloged(true);
                });
              }}
            >
              <option value="">{t("Catalog to folder")}</option>
              {writableFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.id === "root" ? t("Library") : f.name}
                </option>
              ))}
            </select>
            {cataloged && (
              <span className="badge badge-open" role="status">
                <Check size={14} />
                {t("Cataloged")}
              </span>
            )}
          </>
        )}
      </span>
    </span>
  );
}
