import { Download, Folder, Paperclip, RotateCcw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import {
  api,
  type Directory,
  Field,
  Form,
  go,
  Heading,
  Loading,
  type Person,
  refresh,
  run,
  t,
  useData,
} from "./shared.tsx";

export type FolderItem = {
  id: string;
  name: string;
  parent: string | null;
  owner_group_id: string | null;
  canWrite: number;
  canManage: number;
};

type LibraryEntry = {
  id: string;
  folder_id: string;
  asset_id: string;
  name: string;
  creator: string;
  created: number;
  trashed_at: number | null;
  mime: string;
  size: number;
  asset_name: string;
  owner_group_id: string | null;
  canManage: number;
};

type AssetItem = {
  id: string;
  name: string;
  size: number;
  mime: string;
  status: string;
  uploader: string;
  created: number;
};

type LibraryPayload = {
  folders: FolderItem[];
  entries: LibraryEntry[];
  assets: AssetItem[];
};

function formatBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}

async function uploadAsset(file: File, progress: (n: number) => void) {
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
}: {
  done: (id: string, file: File) => void;
  accept?: string;
}) {
  const [progress, set] = useState<number>();
  return (
    <label className="upload">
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
      `[${file.name.replace(/[[\]\\\n]/g, "_")} (${file.size} B)](${location.origin}/assets/${id})`,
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
        {busy && <Loading />}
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

export function Media({
  src,
  name,
  mime,
  assetId,
  writableFolders,
}: {
  src: string;
  name: string;
  mime?: string;
  assetId?: string;
  writableFolders?: FolderItem[];
}) {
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
      <div className="row" style={{ margin: 0 }}>
        <a className="preview-link" href={`${src}?download`} download={name}>
          <Download size={15} />
          {name}
        </a>
        {assetId && writableFolders && writableFolders.length > 0 && (
          <select
            aria-label={t("Catalog to folder")}
            value=""
            onChange={(e) => {
              const folderId = e.target.value;
              if (!folderId) return;
              run(async () => {
                await api("/library/entries", { assetId, folderId, name });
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
        )}
      </div>
    </span>
  );
}

function FolderTree({
  folders,
  parentId,
  activeId,
  depth,
}: {
  folders: FolderItem[];
  parentId: string | null;
  activeId: string;
  depth: number;
}) {
  const children = folders.filter((f) => f.parent === parentId);
  return children.map((f) => (
    <div key={f.id}>
      <a
        className="folder-link"
        style={{ paddingLeft: `${10 + depth * 16}px` }}
        href={f.id === "root" ? "#files" : `#files/${f.id}`}
        aria-current={activeId === f.id ? "page" : undefined}
      >
        <Folder size={15} />
        <span>{f.id === "root" ? t("Library") : f.name}</span>
      </a>
      <FolderTree folders={folders} parentId={f.id} activeId={activeId} depth={depth + 1} />
    </div>
  ));
}

function EntryRow({
  entry,
  folders,
  canManage,
}: {
  entry: LibraryEntry;
  folders: FolderItem[];
  canManage: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  return (
    <article className="entry-card">
      <Media src={`/assets/${entry.asset_id}`} name={entry.name} mime={entry.mime} />
      <div className="row">
        <span className="meta tabular">{formatBytes(entry.size)}</span>
        {canManage && !renaming && (
          <>
            <button type="button" onClick={() => setRenaming(true)}>
              {t("Rename")}
            </button>
            <select
              aria-label={t("Move to folder")}
              value={entry.folder_id}
              onChange={(e) => {
                const folderId = e.target.value;
                run(async () => {
                  await api(`/library/entries/${entry.id}`, { folderId });
                  refresh();
                });
              }}
            >
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.id === "root" ? t("Library") : f.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                run(async () => {
                  await api(`/library/entries/${entry.id}`, { trash: true });
                  refresh();
                })
              }
            >
              <Trash2 size={15} />
              {t("Move to trash")}
            </button>
          </>
        )}
      </div>
      {renaming && (
        <Form
          submit={async (f) => {
            await api(`/library/entries/${entry.id}`, { name: f.get("name") });
            setRenaming(false);
            refresh();
          }}
        >
          <Field label="Name" name="name" value={entry.name} required />
          <div className="row">
            <button className="primary" type="submit">
              {t("Save")}
            </button>
            <button type="button" onClick={() => setRenaming(false)}>
              {t("Cancel")}
            </button>
          </div>
        </Form>
      )}
    </article>
  );
}

function TrashView({ entries }: { entries: LibraryEntry[] }) {
  if (!entries.length) {
    return (
      <div className="sheet">
        <p className="empty-state">{t("Trash is empty")}</p>
      </div>
    );
  }
  return (
    <div className="sheet">
      {entries.map((entry) => (
        <article className="entry-card" key={entry.id}>
          <strong>{entry.name}</strong>
          <div className="row">
            <span className="meta tabular">{formatBytes(entry.size)}</span>
            <button
              type="button"
              onClick={() =>
                run(async () => {
                  await api(`/library/entries/${entry.id}`, { restore: true });
                  refresh();
                })
              }
            >
              <RotateCcw size={15} />
              {t("Restore")}
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (
                  confirm(
                    t(
                      "Remove this entry from library trash? The underlying asset remains available in threads and avatars.",
                    ),
                  )
                ) {
                  run(async () => {
                    await api(`/library/entries/${entry.id}`, { purge: true });
                    refresh();
                  });
                }
              }}
            >
              {t("Empty from trash")}
            </button>
          </div>
        </article>
      ))}
    </div>
  );
}

function AssetsView({
  assets,
  writableFolders,
  isAdmin,
}: {
  assets: AssetItem[];
  writableFolders: FolderItem[];
  isAdmin: boolean;
}) {
  if (!assets.length) {
    return (
      <div className="sheet">
        <p className="empty-state">{t("No assets yet")}</p>
      </div>
    );
  }
  return (
    <div className="sheet">
      {assets.map((asset) => (
        <article className="entry-card" key={asset.id}>
          <Media src={`/assets/${asset.id}`} name={asset.name} mime={asset.mime} />
          <div className="row">
            <span className="meta tabular">{formatBytes(asset.size)}</span>
            <select
              aria-label={t("Catalog to folder")}
              value=""
              onChange={(e) => {
                const folderId = e.target.value;
                if (!folderId) return;
                run(async () => {
                  await api("/library/entries", {
                    assetId: asset.id,
                    folderId,
                    name: asset.name,
                  });
                  refresh();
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
            {isAdmin && asset.status === "active" && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (
                    confirm(
                      t(
                        "Destroy this asset permanently? All stored bytes and library links will be removed.",
                      ),
                    )
                  ) {
                    run(async () => {
                      await api(`/assets/${asset.id}/purge`, {});
                      refresh();
                    });
                  }
                }}
              >
                {t("Destroy asset")}
              </button>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

function LibraryView({
  lib,
  dir,
  activeFolder,
  writableFolders,
  isAdmin,
  canCreateSubfolder,
}: {
  lib: LibraryPayload;
  dir: Directory;
  activeFolder: FolderItem;
  writableFolders: FolderItem[];
  isAdmin: boolean;
  canCreateSubfolder: boolean;
}) {
  const folderEntries = lib.entries.filter(
    (e) => e.trashed_at === null && e.folder_id === activeFolder.id,
  );
  const childFolders = lib.folders.filter((f) => f.parent === activeFolder.id);
  return (
    <div className="library-shell">
      <aside className="library-sidebar">
        <h3>{t("Folder")}</h3>
        <div className="folder-tree">
          <FolderTree folders={lib.folders} parentId={null} activeId={activeFolder.id} depth={0} />
        </div>
        {canCreateSubfolder && (
          <details>
            <summary>{t("New folder")}</summary>
            <Form
              submit={async (f, requestId) => {
                const result = await api<{ id: string }>("/folders", {
                  requestId,
                  name: f.get("name"),
                  parent: activeFolder.id,
                  group: isAdmin ? f.get("group") || null : activeFolder.owner_group_id,
                });
                go(`files/${result.id}`);
              }}
            >
              <Field label="Name" name="name" required />
              {isAdmin && (
                <label>
                  {t("Groups")}
                  <select name="group" defaultValue={activeFolder.owner_group_id ?? ""}>
                    <option value="">{t("No group")}</option>
                    {dir.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button className="primary" type="submit">
                {t("Create")}
              </button>
            </Form>
          </details>
        )}
      </aside>

      <section className="library-main">
        <div className="row" style={{ marginTop: 0 }}>
          <h2>{activeFolder.id === "root" ? t("Library") : activeFolder.name}</h2>
          {activeFolder.parent && (
            <a
              className="meta"
              href={activeFolder.parent === "root" ? "#files" : `#files/${activeFolder.parent}`}
            >
              {t("Folder")} ↑
            </a>
          )}
          {!!activeFolder.canManage && (
            <button
              type="button"
              onClick={() =>
                run(async () => {
                  await api(`/folders/${activeFolder.id}/delete`, {});
                  go(activeFolder.parent === "root" ? "files" : `files/${activeFolder.parent}`);
                })
              }
            >
              {t("Delete folder")}
            </button>
          )}
        </div>

        <div className="sheet">
          {childFolders.map((f) => (
            <a className="entry" key={f.id} href={`#files/${f.id}`}>
              <Folder size={18} />
              <span className="entry-title">{f.name}</span>
            </a>
          ))}
          {folderEntries.map((entry) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              folders={writableFolders}
              canManage={!!entry.canManage}
            />
          ))}
          {!childFolders.length && !folderEntries.length && (
            <p className="empty-state">{t("No entries in this folder")}</p>
          )}
        </div>
      </section>
    </div>
  );
}

export function Files({ me, folder }: { me: Person; folder?: string }) {
  const lib = useData<LibraryPayload>("/files");
  const dir = useData<Directory>("/members");
  if (!lib || !dir) return <Loading />;

  const section: "library" | "trash" | "assets" =
    folder === "trash" ? "trash" : folder === "assets" ? "assets" : "library";
  const isAdmin = me.role === "admin";
  const ledGroups = new Set(
    dir.roster.filter((r) => r.member === me.id && r.rank === "lead").map((r) => r.group_id),
  );
  const currentId = section === "library" && folder ? folder : "root";
  const current = lib.folders.find((f) => f.id === currentId);
  if (section === "library" && !current) {
    return (
      <>
        <Heading label="Library" />
        <div className="sheet">
          <div className="empty-state">
            <p role="status">{t("Folder not found")}</p>
            <p style={{ marginTop: 12 }}>
              <a href="#files">{t("Library")}</a>
            </p>
          </div>
        </div>
      </>
    );
  }

  const activeFolder = current ?? lib.folders.find((f) => f.id === "root");
  const writableFolders = lib.folders.filter((f) => !!f.canWrite);
  const canCreateSubfolder =
    isAdmin || (!!activeFolder?.owner_group_id && ledGroups.has(activeFolder.owner_group_id));
  const trashedEntries = lib.entries.filter((e) => e.trashed_at !== null);

  return (
    <>
      <Heading label="Library">
        {section === "library" && !!activeFolder?.canWrite && (
          <Upload
            done={(assetId, file) =>
              run(async () => {
                await api("/library/entries", {
                  assetId,
                  folderId: activeFolder.id,
                  name: file.name,
                });
                refresh();
              })
            }
          />
        )}
      </Heading>
      <div className="segmented">
        <button type="button" aria-pressed={section === "library"} onClick={() => go("files")}>
          {t("Library")}
        </button>
        <button type="button" aria-pressed={section === "trash"} onClick={() => go("files/trash")}>
          {t("Trash")} ({trashedEntries.length})
        </button>
        <button
          type="button"
          aria-pressed={section === "assets"}
          onClick={() => go("files/assets")}
        >
          {t("Assets")} ({lib.assets.length})
        </button>
      </div>

      {section === "library" && activeFolder && (
        <LibraryView
          lib={lib}
          dir={dir}
          activeFolder={activeFolder}
          writableFolders={writableFolders}
          isAdmin={isAdmin}
          canCreateSubfolder={canCreateSubfolder}
        />
      )}

      {section === "trash" && <TrashView entries={trashedEntries} />}

      {section === "assets" && (
        <AssetsView assets={lib.assets} writableFolders={writableFolders} isAdmin={isAdmin} />
      )}
    </>
  );
}
