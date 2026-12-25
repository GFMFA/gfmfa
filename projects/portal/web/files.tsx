import { ArrowLeft, Check, Folder, FolderInput, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Media, Upload } from "./media.tsx";
import {
  api,
  type Directory,
  Field,
  Form,
  go,
  Heading,
  type Person,
  run,
  Skeleton,
  t,
  warn,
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
  currentFolderName,
  canManage,
  onReload,
}: {
  entry: LibraryEntry;
  folders: FolderItem[];
  currentFolderName: string;
  canManage: boolean;
  onReload: () => Promise<void>;
}) {
  const [renaming, setRenaming] = useState(false);
  const hasCurrent = folders.some((f) => f.id === entry.folder_id);
  const canMove = folders.some((f) => f.id !== entry.folder_id);
  return (
    <article className="entry-card">
      <div className="entry-head">
        <strong className="entry-title">{entry.name}</strong>
        <span className="meta tabular">{formatBytes(entry.size)}</span>
      </div>
      <Media
        src={`/assets/${entry.asset_id}`}
        name={entry.name}
        mime={entry.mime}
        actionLabel={t("Download")}
      />
      {canManage && !renaming && (
        <div className="entry-actions">
          <button type="button" onClick={() => setRenaming(true)}>
            {t("Rename")}
          </button>
          {canMove && (
            <label className="inline-control">
              <FolderInput size={15} aria-hidden="true" />
              <span>{t("Move to folder")}</span>
              <select
                aria-label={t("Move to folder")}
                value={entry.folder_id}
                onChange={(e) => {
                  const folderId = e.target.value;
                  if (folderId === entry.folder_id) return;
                  run(async () => {
                    await api(`/library/entries/${entry.id}`, { folderId });
                    await onReload();
                  });
                }}
              >
                {!hasCurrent && (
                  <option value={entry.folder_id} disabled>
                    {currentFolderName}
                  </option>
                )}
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.id === "root" ? t("Library") : f.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            onClick={() =>
              run(async () => {
                await api(`/library/entries/${entry.id}`, { trash: true });
                await onReload();
              })
            }
          >
            <Trash2 size={15} />
            {t("Move to trash")}
          </button>
        </div>
      )}
      {renaming && (
        <Form
          submit={async (f) => {
            await api(`/library/entries/${entry.id}`, { name: f.get("name") });
            setRenaming(false);
            await onReload();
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

function TrashView({
  entries,
  folders,
  onReload,
}: {
  entries: LibraryEntry[];
  folders: FolderItem[];
  onReload: () => Promise<void>;
}) {
  if (!entries.length) {
    return (
      <div className="sheet">
        <p className="empty-state">{t("Trash is empty")}</p>
      </div>
    );
  }
  const folderName = (folderId: string) => {
    const found = folders.find((f) => f.id === folderId);
    return !found || found.id === "root" ? t("Library") : found.name;
  };
  return (
    <div className="sheet">
      {entries.map((entry) => (
        <article className="entry-card" key={entry.id}>
          <div className="entry-head">
            <strong className="entry-title">{entry.name}</strong>
            <div className="entry-head-meta">
              <span className="meta row-inline">
                <Folder size={13} aria-hidden="true" />
                {folderName(entry.folder_id)}
              </span>
              <span className="meta tabular">{formatBytes(entry.size)}</span>
            </div>
          </div>
          <div className="entry-actions">
            <button
              type="button"
              onClick={() =>
                run(async () => {
                  await api(`/library/entries/${entry.id}`, { restore: true });
                  await onReload();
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
                    await onReload();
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
  onReload,
}: {
  assets: AssetItem[];
  writableFolders: FolderItem[];
  isAdmin: boolean;
  onReload: () => Promise<void>;
}) {
  const [cataloged, setCataloged] = useState<Record<string, boolean>>({});
  if (!assets.length) {
    return (
      <div className="sheet">
        <p className="empty-state">{t("No assets yet")}</p>
      </div>
    );
  }
  return (
    <div className="sheet">
      {assets.map((asset) => {
        const isActive = asset.status === "active";
        return (
          <article className="entry-card" key={asset.id}>
            <div className="entry-head">
              <strong className="entry-title">{asset.name}</strong>
              <div className="entry-head-meta">
                <span className="meta tabular">{formatBytes(asset.size)}</span>
                {!isActive && (
                  <span className="badge badge-warn" role="status">
                    {t("Purging")}
                  </span>
                )}
              </div>
            </div>
            {isActive && (
              <>
                <Media
                  src={`/assets/${asset.id}`}
                  name={asset.name}
                  mime={asset.mime}
                  actionLabel={t("Download")}
                />
                {(writableFolders.length > 0 || isAdmin) && (
                  <div className="entry-actions">
                    {writableFolders.length > 0 && (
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
                            await onReload();
                            setCataloged((prev) => ({ ...prev, [asset.id]: true }));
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
                    {cataloged[asset.id] && (
                      <span className="badge badge-open" role="status">
                        <Check size={14} />
                        {t("Cataloged")}
                      </span>
                    )}
                    {isAdmin && (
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
                              await onReload();
                            });
                          }
                        }}
                      >
                        {t("Destroy asset")}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </article>
        );
      })}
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
  onReload,
}: {
  lib: LibraryPayload;
  dir: Directory;
  activeFolder: FolderItem;
  writableFolders: FolderItem[];
  isAdmin: boolean;
  canCreateSubfolder: boolean;
  onReload: () => Promise<void>;
}) {
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const renamingFolder = renamingFolderId === activeFolder.id;
  const folderEntries = lib.entries.filter(
    (e) => e.trashed_at === null && e.folder_id === activeFolder.id,
  );
  const childFolders = lib.folders.filter((f) => f.parent === activeFolder.id);
  const parentFolder = activeFolder.parent
    ? lib.folders.find((f) => f.id === activeFolder.parent)
    : undefined;
  const activeFolderLabel = activeFolder.id === "root" ? t("Library") : activeFolder.name;
  return (
    <div className="library-shell">
      <aside className="library-sidebar">
        <h3>{t("Folders")}</h3>
        <div className="folder-tree">
          <FolderTree folders={lib.folders} parentId={null} activeId={activeFolder.id} depth={0} />
        </div>
        {canCreateSubfolder && (
          <details key={activeFolder.id}>
            <summary>{t("New folder")}</summary>
            <Form
              submit={async (f, requestId) => {
                const result = await api<{ id: string }>("/folders", {
                  requestId,
                  name: f.get("name"),
                  parent: activeFolder.id,
                  group: isAdmin ? f.get("group") || null : activeFolder.owner_group_id,
                });
                await onReload();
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
        <div className="folder-header">
          {parentFolder && (
            <a
              className="back-link"
              style={{ marginBottom: 0 }}
              href={parentFolder.id === "root" ? "#files" : `#files/${parentFolder.id}`}
            >
              <ArrowLeft size={15} />
              {parentFolder.id === "root" ? t("Library") : parentFolder.name}
            </a>
          )}
          <h2>{activeFolderLabel}</h2>
          {!!activeFolder.canManage && (
            <div className="row" style={{ margin: 0 }}>
              <button
                type="button"
                aria-expanded={renamingFolder}
                onClick={() => setRenamingFolderId(renamingFolder ? null : activeFolder.id)}
              >
                {t("Rename")}
              </button>
              <button
                type="button"
                onClick={() =>
                  run(async () => {
                    await api(`/folders/${activeFolder.id}/delete`, {});
                    await onReload();
                    go(activeFolder.parent === "root" ? "files" : `files/${activeFolder.parent}`);
                  })
                }
              >
                {t("Delete folder")}
              </button>
            </div>
          )}
        </div>

        {!!activeFolder.canManage && renamingFolder && (
          <div className="inline-panel">
            <Form
              key={`${activeFolder.id}:${activeFolder.name}`}
              submit={async (f) => {
                await api(`/folders/${activeFolder.id}`, {
                  name: f.get("name"),
                  ...(isAdmin ? { group: f.get("group") || null } : {}),
                });
                await onReload();
                setRenamingFolderId(null);
              }}
            >
              <Field label="Name" name="name" value={activeFolder.name} required />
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
              <div className="row" style={{ margin: 0 }}>
                <button className="primary" type="submit">
                  {t("Save")}
                </button>
                <button type="button" onClick={() => setRenamingFolderId(null)}>
                  {t("Cancel")}
                </button>
              </div>
            </Form>
          </div>
        )}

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
              currentFolderName={activeFolderLabel}
              canManage={!!entry.canManage}
              onReload={onReload}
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
  const [lib, setLib] = useState<LibraryPayload>();
  const [dir, setDir] = useState<Directory>();
  const seq = useRef(0);

  const loadLibrary = useCallback(async () => {
    const ticket = ++seq.current;
    const next = await api<LibraryPayload>("/files");
    if (seq.current === ticket) setLib(next);
  }, []);

  useEffect(() => {
    let active = true;
    const sync = () => {
      const ticket = ++seq.current;
      Promise.all([api<LibraryPayload>("/files"), api<Directory>("/members")])
        .then(([nextLib, nextDir]) => {
          if (!active || seq.current !== ticket) return;
          setLib(nextLib);
          setDir(nextDir);
        })
        .catch(warn);
    };
    sync();
    window.addEventListener("refresh", sync);
    return () => {
      active = false;
      window.removeEventListener("refresh", sync);
    };
  }, []);

  if (!lib || !dir) {
    return (
      <Skeleton variant={folder === "trash" || folder === "assets" ? "library-sheet" : "library"} />
    );
  }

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
            primary
            done={(assetId, file) =>
              run(async () => {
                await api("/library/entries", {
                  assetId,
                  folderId: activeFolder.id,
                  name: file.name,
                });
                await loadLibrary();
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
          onReload={loadLibrary}
        />
      )}

      {section === "trash" && (
        <TrashView entries={trashedEntries} folders={lib.folders} onReload={loadLibrary} />
      )}

      {section === "assets" && (
        <AssetsView
          assets={lib.assets}
          writableFolders={writableFolders}
          isAdmin={isAdmin}
          onReload={loadLibrary}
        />
      )}
    </>
  );
}
