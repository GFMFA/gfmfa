import { useEffect } from "react";
import type { DriveItem } from "../records.ts";
import { useLoad } from "./api.ts";
import { Dialog, ErrorText, Loading } from "./Controls.tsx";
import { Glyph } from "./Folders.tsx";
import { driveFile, driveHref, Preview, type Sequence } from "./Viewer.tsx";

function FolderContents({ item }: { item: DriveItem }) {
  const { data, error, reload } = useLoad("drive", { space: item.space, parent: item.id });
  return (
    <>
      {!data && !error && <Loading />}
      <ErrorText message={error} retry={reload} />
      {data &&
        (data.items.length ? (
          <ul className="folder-contents">
            {data.items.map((child) => (
              <li key={child.id} className="row">
                <Glyph folder={child.kind === "folder"} />
                {child.name}
              </li>
            ))}
          </ul>
        ) : (
          <p>文件夹为空。</p>
        ))}
    </>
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
  return (
    <Dialog dismissOnOutside title={current?.name ?? "网盘预览"} close={close}>
      {file || (!data && !error && item.mime?.startsWith("image/")) ? (
        <Preview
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
        <div className="stack">
          {!data && !error && <Loading label="正在读取网盘" />}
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
