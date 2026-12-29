import { useState } from "react";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, ErrorText, Loading } from "./Controls.tsx";
import { Glyph } from "./Folders.tsx";
import type { Summary } from "./scope.ts";

function KindGlyph({ kind }: { kind: "post" | "entry" | "folder" | "file" }) {
  if (kind === "folder" || kind === "file") return <Glyph folder={kind === "folder"} />;
  return (
    <svg
      className="glyph trash-glyph"
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinejoin="round"
    >
      {kind === "post" ? (
        <path d="M4 2.5h10v13H4zM6.5 6h5M6.5 9h5M6.5 12h3" />
      ) : (
        <path d="M3 4h12v8.5H7.5L4 15v-2.5H3z" />
      )}
    </svg>
  );
}

export default function Trash({ space }: { space: Summary }) {
  const list = useLoad("bin", { space: space.id });
  const [pending, set] = useState<string>();
  const chosen =
    !space.archived && list.data?.find((row) => !row.restriction && row.removal === pending);
  const task = useTask();
  return (
    <section className="space-trash">
      <div className="location">
        <nav className="crumbs row wrap" aria-label="当前位置">
          <a href="?tab=manage">管理</a>
          <span>
            <span aria-hidden="true">/</span>
            <span aria-current="page">回收站</span>
          </span>
        </nav>
      </div>
      {space.archived && (
        <p className="frozen" role="status">
          空间已归档。取消归档后可恢复或永久删除内容。
        </p>
      )}
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error || task.error} retry={list.reload} />
      {list.data?.map((row) => (
        <fieldset
          key={row.id}
          className="list-row row wrap trash-row"
          aria-label={[row.context, row.label].filter(Boolean).join(" · ")}
        >
          <div className="trash-item grow">
            <KindGlyph kind={row.kind} />
            <div className="trash-details">
              <strong>{row.label}</strong>
              {row.context && <div className="trash-context">{row.context}</div>}
              <small className="trash-expiry">
                将于{" "}
                <time className="time" dateTime={new Date(row.expires).toISOString()}>
                  {new Date(row.expires).toLocaleString("zh-CN")}
                </time>{" "}
                永久删除
              </small>
              {row.restriction && <small className="trash-restriction">{row.restriction}</small>}
            </div>
          </div>
          {!space.archived && !row.restriction && (
            <div className="row trash-actions">
              <button
                className="link"
                type="button"
                disabled={task.busy}
                onClick={() =>
                  task.run(async () => {
                    await call("restore", { id: row.id, removal: row.removal });
                    list.reload();
                  })
                }
              >
                恢复
              </button>
              <button type="button" className="warn" onClick={() => set(row.removal)}>
                永久删除
              </button>
            </div>
          )}
        </fieldset>
      ))}
      {list.data?.length === 0 && (
        <p className="empty">
          回收站为空。
          <a className="link" href="?tab=manage">
            返回管理
          </a>
        </p>
      )}
      {chosen && (
        <Confirm
          destructive
          title="永久删除"
          confirm="确认永久删除"
          close={() => set(undefined)}
          accept={async () => {
            if (chosen.kind === "file" || chosen.kind === "folder")
              await call("eraseItem", {
                id: chosen.id,
                removal: chosen.removal,
                fromTrash: true,
                confirm: true,
              });
            else
              await call("erase", {
                id: chosen.id,
                kind: chosen.kind,
                removal: chosen.removal,
                fromTrash: true,
                confirm: true,
              });
            list.reload();
          }}
        >
          <div className="decision-subject">
            <strong>{chosen.label}</strong>
            {chosen.context && <div>{chosen.context}</div>}
          </div>
          <p>
            {chosen.kind === "post"
              ? "整篇帖子和全部回复（包括已移入回收站的回复）"
              : chosen.kind === "folder"
                ? "文件夹及其全部内容（包括已移入回收站的项目）"
                : "此内容及其历史版本"}
            将永久删除，无法恢复。独立副本会保留。
          </p>
        </Confirm>
      )}
    </section>
  );
}
