import { useContext, useState } from "react";
import type { Prose } from "../content.ts";
import type { Entry } from "../records.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Blocks } from "./Blocks.tsx";
import { Dialog, ErrorText } from "./Controls.tsx";
import { ReadContext } from "./Inline.tsx";
import type { Summary } from "./scope.ts";
import { Text } from "./Text.tsx";

export function Checklist({
  entry,
  prose,
  reload,
}: {
  entry: Entry;
  prose: Prose;
  reload: () => void;
}) {
  const [pending, setPending] = useState<Prose>();
  const [retry, setRetry] = useState(0);
  const task = useTask();
  function toggle(index: number) {
    const next = {
      ...prose,
      data: prose.data.map((item, i) =>
        i === index && item.kind === "check" ? { ...item, checked: !item.checked } : item,
      ),
    };
    task.run(async () => {
      setPending(next);
      try {
        await call("revise", {
          id: entry.id,
          version: entry.version,
          blocks: entry.blocks.map((b) => (b.id === prose.id ? next : b)),
        });
        reload();
      } catch (error) {
        setPending(undefined);
        setRetry(index);
        throw error;
      }
    });
  }
  return (
    <>
      <Text prose={pending ?? prose} toggle={pending ? undefined : toggle} />
      <ErrorText message={task.error} retry={() => toggle(retry)} />
    </>
  );
}

export function Versions({
  entry,
  space,
  close,
}: {
  space: Summary;
  entry: Entry;
  close: () => void;
}) {
  const reading = useContext(ReadContext);
  const { data, error, reload } = useLoad("history", { id: entry.id });
  const [version, select] = useState(entry.version - 1);
  return (
    <Dialog dismissOnOutside title="编辑记录" close={close}>
      <div className="stack">
        <ErrorText message={error} retry={reload} />
        {data && (
          <ReadContext.Provider
            value={{
              bylines: data.bylines,
              targets: data.targets,
              jump(id) {
                close();
                reading?.jump(id);
              },
            }}
          >
            <label>
              比较版本
              <select value={version} onChange={(e) => select(Number(e.target.value))}>
                {data.versions.slice(0, -1).map((row) => (
                  <option key={row.version} value={row.version}>
                    第 {row.version} 版
                  </option>
                ))}
              </select>
            </label>
            <div className="versions">
              {data.versions
                .filter((row) => row.version === version || row === data.versions.at(-1))
                .map((row) => (
                  <section key={row.version}>
                    <small>
                      {row === data.versions.at(-1) ? "当前版本" : `第 ${row.version} 版`} ·{" "}
                      {new Date(row.edited ?? row.created).toLocaleString("zh-CN")}
                    </small>
                    {row.title && <h3>{row.title}</h3>}
                    <Blocks
                      space={space}
                      blocks={row.blocks}
                      links={data.links}
                      assets={data.assets}
                    />
                  </section>
                ))}
            </div>
          </ReadContext.Provider>
        )}
        <button className="end" type="button" onClick={close}>
          关闭
        </button>
      </div>
    </Dialog>
  );
}
