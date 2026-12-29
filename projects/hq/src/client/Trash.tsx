import { useState } from "react";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, ErrorText, Loading } from "./Controls.tsx";
import type { Summary } from "./scope.ts";

export default function Trash({ space }: { space: Summary }) {
  const list = useLoad("bin", { space: space.id });
  const [pending, set] = useState<string>();
  const chosen =
    !space.archived && list.data?.find((row) => !row.restriction && row.removal === pending);
  const task = useTask();
  return (
    <section className="stack">
      <div className="row">
        <a href="?tab=manage">管理</a> / <h3>回收站</h3>
      </div>
      {space.archived && <p>空间已归档。取消归档后可恢复或永久删除内容。</p>}
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error || task.error} retry={list.reload} />
      {list.data?.map((row) => (
        <fieldset
          key={row.id}
          className="list-row row wrap"
          aria-label={[row.context, row.label].filter(Boolean).join(" · ")}
        >
          <div className="grow">
            <strong>{row.label}</strong>
            {row.context && <div>{row.context}</div>}
            <div>
              <small>将于 {new Date(row.expires).toLocaleString("zh-CN")} 永久删除</small>
            </div>
            {row.restriction && <small>{row.restriction}</small>}
          </div>
          {!space.archived && !row.restriction && (
            <>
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
            </>
          )}
        </fieldset>
      ))}
      {list.data?.length === 0 && (
        <div>
          <span>回收站为空。</span> <a href="?tab=posts">返回帖子</a>
        </div>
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
