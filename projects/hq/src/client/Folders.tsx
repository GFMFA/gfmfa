import { useLoad } from "./api.ts";
import { ErrorText } from "./Controls.tsx";
export function Glyph({ folder }: { folder: boolean }) {
  return (
    <svg
      className="glyph"
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path d={folder ? "M2 4h5l1.5 1.5H14V13H2z" : "M4 1.5h5l3.5 4v9H4zM9 2v4h4"} />
    </svg>
  );
}

export function Folders({
  space,
  parent,
  open,
  omit,
}: {
  space: string;
  parent?: string;
  open: (id?: string) => void;
  omit?: string;
}) {
  const list = useLoad("drive", { space, parent });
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
