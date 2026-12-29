import { useEffectEvent, useLayoutEffect, useState } from "react";
import type { Calls } from "../http.ts";
import { matches } from "../recognition.ts";
import { call, HttpError, useLoad, useTask } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { memberLabel, type Person } from "./Picker.tsx";
import { Identity } from "./Profiles.tsx";

type Options = Calls["selection"]["output"];
type Props = { id: string; name: string; close: () => void };

export default function Conversion({ id, name, close }: Props) {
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
  return (
    <Roster
      id={id}
      name={name}
      close={close}
      options={options.data}
      people={directory.data}
      reload={directory.reload}
      error={directory.error}
    />
  );
}

function include(list: string[], member: string, checked: boolean) {
  return checked ? [...list, member] : list.filter((m) => member !== m);
}

function Roster({
  id,
  name,
  close,
  options,
  people,
  reload,
  error,
}: { options: Options; people: Person[]; reload: () => void; error: string } & Props) {
  const [members, select] = useState(options.selected);
  const [managers, appoint] = useState(options.managers);
  const [excluded, warn] = useState<string[]>();
  const [changed, update] = useState<string[]>();
  const [pending, recheck] = useState<{ warning: string[]; conflict?: string }>();
  const [refusal, refuse] = useState("");
  const [query, search] = useState("");
  const results = people.filter((person) => matches(person, query));
  const task = useTask();
  const directoryError = (
    <ErrorText message={error && `未能刷新成员名单。${error}`} retry={reload} />
  );

  const reconcile = useEffectEvent((current: Person[]) => {
    const active = new Set(current.map((person) => person.id));
    const selected = members.filter((member) => active.has(member));
    if (selected.length === members.length) {
      // A conflict can also mean the Space was archived or another write won.
      if (pending?.conflict) {
        refuse(pending.conflict);
        recheck(undefined);
        return;
      }
      if (!pending && !excluded?.some((member) => !active.has(member))) return;
    }
    const remaining = managers.filter((member) => active.has(member));
    const warning = pending?.warning.filter((member) => active.has(member));
    select(selected);
    appoint(remaining);
    update(warning ?? changed ?? []);
    warn(remaining.length ? warning : undefined);
    recheck(undefined);
  });
  useLayoutEffect(() => {
    reconcile(people);
  }, [people]);

  async function confirm(excluded: string[]) {
    refuse("");
    const result = await call("makePrivate", { id, members, managers, excluded }).catch((error) => {
      if (error instanceof HttpError && error.status === 409) return error;
      throw error;
    });
    if (!(result instanceof HttpError) && !result?.excluded) {
      location.reload();
      return;
    }
    // A foreground recheck must supersede older directory reads, and vice versa.
    recheck(
      result instanceof HttpError
        ? { warning: excluded, conflict: result.message }
        : { warning: result.excluded },
    );
    reload();
  }

  if (excluded) {
    const describe = (list: string[]) =>
      people
        .filter((p) => list.includes(p.id))
        .map(memberLabel)
        .join("、");
    return (
      <Dialog key={JSON.stringify(excluded)} title="改为私密空间" close={close}>
        <div className="stack review-roster">
          <p>只有所选成员能查看“{name}”，之后不能再改为全员可见。</p>
          <div className="review-names">
            {changed && <strong role="alert">名单已更新，请重新核对。</strong>}
            {excluded.length > 0 && (
              <div className="error">
                <strong>未添加到私密空间的成员</strong>
                <p>{describe(excluded)}</p>
                <p>这些成员贡献过内容，改为私密后将无法访问。</p>
              </div>
            )}
            <p>空间负责人　{describe(managers)}</p>
            <p>空间成员　{describe(members)}</p>
          </div>
          <ErrorText message={task.error || refusal} />
          {directoryError}
          <div className="row wrap review-actions">
            <button type="button" disabled={task.busy || !!pending} onClick={() => warn(undefined)}>
              调整名单
            </button>
            <button type="button" className="end" onClick={close}>
              取消
            </button>
            <button
              className="primary"
              type="button"
              disabled={task.busy || !!pending}
              onClick={() => task.run(() => confirm(excluded))}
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
      <div className="stack convert-roster">
        {changed ? (
          <strong role="alert">名单已更新，请重新核对。</strong>
        ) : (
          <p>选择可继续访问“{name}”的成员。已勾选空间负责人、关注者和贡献过内容的成员。</p>
        )}
        <input
          type="search"
          aria-label="查找成员"
          placeholder="姓名、显示名或拼音"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="picker">
          {!results.length && <p className="empty">没有找到成员，请换个姓名或清空搜索。</p>}
          {results.map((p) => (
            <div className="row list-row wrap" key={p.id}>
              <label className="choice grow">
                <input
                  aria-label={`添加${memberLabel(p)}`}
                  type="checkbox"
                  checked={members.includes(p.id)}
                  onChange={(e) => {
                    select(include(members, p.id, e.target.checked));
                    if (!e.target.checked) appoint(include(managers, p.id, false));
                  }}
                />
                <Identity person={p} />
              </label>
              {members.includes(p.id) && (
                <label className="choice">
                  <input
                    type="checkbox"
                    aria-label={`设${memberLabel(p)}为空间负责人`}
                    checked={managers.includes(p.id)}
                    onChange={(e) => appoint(include(managers, p.id, e.target.checked))}
                  />
                  空间负责人
                </label>
              )}
            </div>
          ))}
        </div>
        {!managers.length && <p className="muted">请至少指定一位空间负责人。</p>}
        {directoryError}
        <div className="row">
          <small>已选 {members.length} 人</small>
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
                  (m) => !members.includes(m) && people.some((person) => person.id === m),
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
