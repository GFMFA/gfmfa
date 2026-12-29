import { useRef } from "react";
import { call, useLoad, useTask } from "./api.ts";
import { ErrorText, Loading } from "./Controls.tsx";
import { glideHandlers } from "./motion.ts";
import { Avatar, historicalName } from "./Profiles.tsx";
import { type Summary, spacePath } from "./scope.ts";
import { useReturnScroll } from "./session.ts";
import { stamp } from "./stamp.ts";

function MarkRead({
  post,
  through,
  reload,
}: {
  post: string;
  through: number;
  reload: () => void;
}) {
  const task = useTask();
  const attempted = useRef(through);
  function mark(revision: number) {
    attempted.current = revision;
    task.run(async () => {
      await call("acknowledge", { post, through: revision });
      reload();
    });
  }
  return (
    <div className="read-action">
      <button type="button" className="link" disabled={task.busy} onClick={() => mark(through)}>
        标为已读
      </button>
      <ErrorText message={task.error} retry={() => mark(attempted.current)} />
    </div>
  );
}

export default function Activity({ spaces }: { spaces: Summary[] }) {
  const { data, error, reload } = useLoad("activity", {});
  const glide = glideHandlers("a.row-hit");
  useReturnScroll(!!data);
  if (!data)
    return error ? <ErrorText message={error} retry={reload} /> : <Loading layout="activity" />;
  const direct = new Set(data.direct.map((row) => row.entry));
  const asked = new Set(data.direct.map((row) => row.post));
  const ambient = data.ambient.filter((row) => !direct.has(row.entry));
  const others = Map.groupBy(
    ambient.filter((row) => asked.has(row.post)),
    (row) => row.post,
  );
  const names = new Map(spaces.map((space) => [space.id, space.name]));
  const group = (title: string, rows: typeof data.ambient) =>
    rows.length > 0 && (
      <section className="glide-y" {...glide}>
        <h3>{title}</h3>
        {Array.from(
          Map.groupBy(rows, (row) => row.post),
          ([post, items]) => {
            const first = items[0];
            const related = others.get(post) ?? [];
            const head = [...items, ...related].find((row) => row.seq === 1);
            const subject = head
              ? data.previews[head.entry] || "查看帖子"
              : data.subjects[post] || "主帖内容不可用";
            const url = `${spacePath(first.space)}?post=${post}`;
            const signals = (rows: typeof items) =>
              rows.map(
                (item) =>
                  item.seq > 1 && (
                    <a
                      className="signal row-hit"
                      key={item.entry}
                      href={`${url}&target=${item.entry}`}
                    >
                      <small className="cap sequence">#{item.seq}</small>
                      <span className="signal-body">
                        <span className="post-author">
                          {item.authorActive && (
                            <span aria-hidden="true">
                              <Avatar id={item.authorAvatar} name={item.author} />
                            </span>
                          )}
                          <strong>{historicalName(item.author, !!item.authorActive)}</strong>
                        </span>
                        ：<span>{data.previews[item.entry] || "查看回复"}</span>
                      </span>
                    </a>
                  ),
              );
            return (
              <section key={post} className="list-row post-activity" aria-label={subject}>
                <div className="row">
                  <a className="grow row-hit" href={head ? `${url}&target=${head.entry}` : url}>
                    <strong className="subject">{subject}</strong>
                    <small className="activity-meta">
                      {head && (
                        <span className="post-author">
                          {head.authorActive && (
                            <span aria-hidden="true">
                              <Avatar id={head.authorAvatar} name={head.author} />
                            </span>
                          )}
                          <span>{historicalName(head.author, !!head.authorActive)}</span>
                        </span>
                      )}
                      <span>
                        {head && "· "}
                        {names.get(first.space)} · {stamp(first.at)}
                      </span>
                    </small>
                  </a>
                  <MarkRead post={post} through={data.through} reload={reload} />
                </div>
                {signals(items)}
                {related.some((row) => row.seq > 1) && <small>本帖的其他未读回复</small>}
                {signals(related)}
              </section>
            );
          },
        )}
      </section>
    );
  return (
    <section className="stack feed">
      <h2>动态</h2>
      <ErrorText message={error} retry={reload} />
      {group("@ 我和回复", data.direct)}
      {group(
        "空间未读",
        ambient.filter((row) => !asked.has(row.post)),
      )}
      {!data.direct.length && !data.ambient.length && (
        <div>
          <span>没有未读内容。</span> <a href="/">回到广场</a>
        </div>
      )}
      {data.notices.length > 0 && (
        <section className="glide-y" {...glide}>
          <h3>
            其他提示　<small>不计入未读</small>
          </h3>
          {data.notices.map((row) => {
            const room = spaces.find((s) => s.id === row.space);
            const path = room ? spacePath(room.id) : "/me";
            const [url, action] =
              row.kind === "trash"
                ? [`${path}?tab=manage&trash=1`, "回收站"]
                : row.kind === "lock" || row.kind === "unlock"
                  ? [`${path}?post=${row.target}`, "查看帖子"]
                  : [path, room ? "进入空间" : "个人资料"];
            return (
              <a className="list-row notice row row-hit" href={url} key={row.id}>
                <span className="grow">
                  {row.text} {row.reason}
                  <small>
                    {room?.name}
                    {room && " · "}
                    {stamp(row.at)}
                  </small>
                </span>
                <span className="link">{action}</span>
              </a>
            );
          })}
        </section>
      )}
    </section>
  );
}
