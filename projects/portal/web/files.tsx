import { Download, Folder, Paperclip } from "lucide-react";
import { useRef, useState } from "react";
import {
  api,
  type Directory,
  Field,
  Form,
  go,
  Heading,
  Loading,
  refresh,
  run,
  t,
  useData,
} from "./shared.tsx";

type Asset = {
  id: string;
  name: string;
  mime: string;
  folder_id: string | null;
  size: number;
  status: string;
};
type Library = { folders: { id: string; name: string; parent: string | null }[]; assets: Asset[] };
export async function upload(file: File, folder: string | null, progress: (n: number) => void) {
  const { id } = await api<{ id: string }>("/uploads", {
    name: file.name,
    mime: file.type || "application/octet-stream",
    size: file.size,
    folder_id: folder,
  });
  const path = `/uploads/${id}`;
  let offset = 0,
    retries = 0;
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
      if (r.status === 429 || r.status === 403)
        throw new RangeError(t("Limit reached. Check storage or try later"));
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
  folder = null,
  done,
  accept,
}: {
  folder?: string | null;
  done: (id: string, file: File) => void;
  accept?: string;
}) {
  const [progress, set] = useState<number>();
  return (
    <label className="upload">
      <Paperclip size={17} />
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
              done(await upload(file, folder, set), file);
            } finally {
              set(undefined);
            }
          });
        }}
      />
    </label>
  );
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
    insert(
      `[${file.name.replace(/[[\]\\\n]/g, "_")} · ${file.size} B](${location.origin}/assets/${id})`,
    );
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
                  attach(await upload(file, null, () => {}), file);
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
        {busy && <Loading />}
        <select
          aria-label={t("Mention")}
          value=""
          onChange={(e) => insert(`@[${e.target.value}] `)}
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
export function Media({ src, name, mime }: { src: string; name: string; mime?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [type, set] = useState(mime ?? "");
  return (
    <span
      className="preview"
      ref={(node) => {
        if (!node || type || mime) return;
        fetch(src, { headers: { Range: "bytes=0-0" } })
          .then(async (r) => {
            await r.body?.cancel();
            set(r.headers.get("content-type") || "unknown");
          })
          .catch(() => set("unknown"));
      }}
    >
      {type.startsWith("image/") && (
        <>
          <button type="button" onClick={() => dialog.current?.showModal()}>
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
      <a href={`${src}?download`} download={name}>
        <Download size={16} />
        {name}
      </a>
    </span>
  );
}
export function Files({ folder }: { folder?: string }) {
  const lib = useData<Library>("/files");
  const dir = useData<Directory>("/members");
  if (!lib) return <Loading />;
  const here = lib.folders.find((f) => f.id === folder);
  if (folder && !here)
    return (
      <>
        <p role="status">{t("This folder is unavailable. It may still be syncing.")}</p>
        <a href="#files">{t("Files")}</a>
      </>
    );
  const path = (id?: string | null) => `files${id ? `/${id}` : ""}`;
  return (
    <>
      <Heading label="Files">
        <Upload folder={here?.id ?? "root"} done={refresh} />
      </Heading>
      <div className="row">
        <a href="#files">{t("Files")}</a>
        {here && (
          <>
            <a href={`#${path(here.parent)}`}>↑</a>
            {here.name}
          </>
        )}
      </div>
      <details>
        <summary>{t("New folder")}</summary>
        <Form
          submit={async (f, requestId) => {
            const result = await api<{ id: string }>("/folders", {
              requestId,
              name: f.get("name"),
              parent: here?.id,
              group: f.get("group") || null,
            });
            go(path(result.id));
          }}
        >
          <Field label="Name" name="name" required />
          <select name="group">
            <option value="">{t("No group")}</option>
            {dir?.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <button type="submit">{t("Create")}</button>
        </Form>
      </details>
      {lib.folders
        .filter((f) => f.parent === (here?.id ?? null))
        .map((f) => (
          <a className="entry" key={f.id} href={`#${path(f.id)}`}>
            <Folder />
            {f.name}
          </a>
        ))}
      {lib.assets
        .filter((a) => (here ? a.folder_id === here.id : !a.folder_id || a.folder_id === "root"))
        .map((a) => (
          <article key={a.id}>
            {a.status === "active" ? (
              <Media src={`/assets/${a.id}`} name={a.name} mime={a.mime} />
            ) : (
              <strong>
                {t("Trash")} · {a.name}
              </strong>
            )}
            <div className="row">
              {a.size.toLocaleString()} B
              <select
                aria-label={t("Move to folder")}
                value={a.folder_id ?? ""}
                onChange={(e) => {
                  const target = e.target.value;
                  run(async () => {
                    await api(`/assets/${a.id}`, { folder: target || null });
                    refresh();
                  });
                }}
              >
                <option value="">
                  {t(a.status === "active" ? "No folder" : "Restore to folder")}
                </option>
                <option value="root">{t("Files")}</option>
                {lib.folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              {a.status === "trashed" && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirm(t("Permanently delete this file?")))
                      run(async () => {
                        await api(`/assets/${a.id}`, { folder: null, purge: true });
                        refresh();
                      });
                  }}
                >
                  {t("Delete permanently")}
                </button>
              )}
            </div>
          </article>
        ))}
    </>
  );
}
