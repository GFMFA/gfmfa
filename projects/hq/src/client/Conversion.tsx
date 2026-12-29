import { useState } from "react";
import type { Calls } from "../http.ts";
import { matches } from "../recognition.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { Identity, type Person } from "./Picker.tsx";

type Options = Calls["selection"]["output"];
type Props = { id: string; close: () => void };

export default function Conversion({ id, close }: Props) {
  const options = useLoad("selection", { id });
  const directory = useLoad("directory", {});
  if (!options.data || !directory.data)
    return (
      <Dialog title="改为私密空间" close={close}>
        <ErrorText
          message={options.error || directory.error}
          retry={() => {
            options.reload();
            directory.reload();
          }}
        />
        <button type="button" onClick={close}>
          取消
        </button>
      </Dialog>
    );
  return <Roster id={id} close={close} options={options.data} directory={directory.data} />;
}

function include(list: string[], member: string, checked: boolean) {
  return checked ? [...list, member] : list.filter((m) => member !== m);
}

function Roster({
  id,
  close,
  options,
  directory,
}: { options: Options; directory: Person[] } & Props) {
  const [people, refresh] = useState(directory);
  const [members, select] = useState(options.selected);
  const [managers, appoint] = useState(options.managers);
  const [excluded, warn] = useState<string[]>();
  const [changed, update] = useState<string[]>();
  const [query, search] = useState("");
  const task = useTask();

  if (excluded) {
    const describe = (list: string[]) =>
      people
        .filter((p) => list.includes(p.id))
        .map((p) => p.realName + (p.displayName ? `（${p.displayName}）` : ""))
        .join("、");
    return (
      <Dialog title="改为私密空间" close={close}>
        <div className="stack">
          <p>只有所选成员能查看本空间，之后不能再改为全员可见。</p>
          <p>空间负责人　{describe(managers)}</p>
          <p>空间成员　{describe(members)}</p>
          {changed && <strong role="alert">名单已更新，请重新核对。</strong>}
          {excluded.length > 0 && (
            <div className="error">
              <strong>未添加到私密空间的成员</strong>
              <p>{describe(excluded)}</p>
              <p>这些成员贡献过内容，改为私密后将无法访问。</p>
            </div>
          )}
          <ErrorText message={task.error} />
          <div className="row wrap">
            <button type="button" onClick={() => warn(undefined)}>
              调整名单
            </button>
            <button type="button" className="end" onClick={close}>
              取消
            </button>
            <button
              className="primary"
              type="button"
              disabled={task.busy}
              onClick={() =>
                task.run(async () => {
                  const result = await call("makePrivate", { id, members, managers, excluded });
                  if (result?.excluded) {
                    refresh(await call("directory", {}));
                    update(result.excluded);
                    warn(result.excluded);
                    return;
                  }
                  location.reload();
                })
              }
            >
              确认改为私密空间
            </button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="改为私密空间" close={close}>
      <div className="stack">
        <p>选择可继续访问的成员，并指定至少一位空间负责人。</p>
        <input
          type="search"
          aria-label="查找成员"
          placeholder="姓名、显示名或拼音"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="picker">
          {people
            .filter((p) => matches(p, query))
            .map((p) => (
              <div className="row list-row wrap" key={p.id}>
                <label className="choice grow">
                  <input
                    aria-label={`添加${p.realName}`}
                    type="checkbox"
                    checked={members.includes(p.id)}
                    onChange={(e) => {
                      select(include(members, p.id, e.target.checked));
                      if (!e.target.checked) appoint(include(managers, p.id, false));
                    }}
                  />
                  <span>
                    <Identity person={p} />
                  </span>
                </label>
                {members.includes(p.id) && (
                  <label className="choice">
                    <input
                      type="checkbox"
                      aria-label={`设${p.realName}为空间负责人`}
                      checked={managers.includes(p.id)}
                      onChange={(e) => appoint(include(managers, p.id, e.target.checked))}
                    />
                    空间负责人
                  </label>
                )}
              </div>
            ))}
        </div>
        <div className="row">
          <button type="button" className="end" onClick={close}>
            取消
          </button>
          <button
            type="button"
            disabled={!managers.length}
            className="primary"
            onClick={() =>
              warn(
                [...new Set([...options.contributors, ...(changed ?? [])])].filter(
                  (m) => !members.includes(m),
                ),
              )
            }
          >
            核对名单
          </button>
        </div>
      </div>
    </Dialog>
  );
}
