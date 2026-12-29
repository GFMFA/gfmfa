import { call, useLoad, useTask } from "./api.ts";
import { ErrorText, Loading } from "./Controls.tsx";
import { stamp } from "./PostList.tsx";
import { type Summary, spacePath } from "./scope.ts";

export default function Activity({ spaces }: { spaces: Summary[] }) {
  const { data, error, reload } = useLoad("activity", {});
  const task = useTask();
  if (!data) return error ? <ErrorText message={error} retry={reload} /> : <Loading />;
  const direct = new Set(data.direct.map((row) => row.entry));
  const group = (title: string, rows: typeof data.ambient) =>
    rows.length > 0 && (
      <section>
        <h3>{title}</h3>
        {rows.map((item) => (
          <div key={item.entry} className="row list-row">
            <a
              className="grow"
              href={`${spacePath(item.space)}?post=${item.post}&target=${item.entry}`}
            >
              <span>{data.previews[item.entry] || "查看帖子"}</span>
              <small>
                {spaces.find((space) => space.id === item.space)?.name} · #{item.seq} ·{" "}
                {stamp(item.at)}
              </small>
            </a>
            <button
              type="button"
              title="标记整篇帖子"
              disabled={task.busy}
              onClick={() =>
                task.run(async () => {
                  await call("acknowledge", { post: item.post, through: data.through });
                  reload();
                })
              }
            >
              标为已读
            </button>
          </div>
        ))}
      </section>
    );
  return (
    <section className="stack feed">
      <h2>动态</h2>
      <ErrorText message={error || task.error} retry={reload} />
      {group("@ 我和回复", data.direct)}
      {group(
        "空间未读",
        data.ambient.filter((row) => !direct.has(row.entry)),
      )}
      {!data.direct.length && !data.ambient.length && (
        <div>
          <span>没有未读内容。</span> <a href="/">回到广场</a>
        </div>
      )}
      {data.notices.length > 0 && (
        <section>
          <h3>
            其他提示　<small>不计入未读</small>
          </h3>
          {data.notices.map((row) => {
            const room = spaces.find((s) => s.id === row.space);
            const path = room ? spacePath(room.id) : "/me";
            const url =
              row.kind === "trash"
                ? `${path}?tab=manage&trash=1`
                : row.kind === "lock" || row.kind === "unlock"
                  ? `${path}?post=${row.target}`
                  : path;
            return (
              <div className="list-row" key={row.id}>
                <small>
                  {room?.name}
                  {room && " · "}
                  {stamp(row.at)}
                </small>
                <p>
                  {row.text} {row.reason}
                </p>
                <a href={url}>{row.kind === "trash" ? "回收站" : room ? "前往查看" : "个人资料"}</a>
              </div>
            );
          })}
        </section>
      )}
    </section>
  );
}
