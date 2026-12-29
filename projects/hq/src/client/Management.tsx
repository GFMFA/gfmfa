import { useState } from "react";
import type { Calls } from "../http.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, Dialog, ErrorText, Loading } from "./Controls.tsx";
import Conversion from "./Conversion.tsx";
import { fileSize } from "./file-size.ts";
import { type Person, Picker } from "./Picker.tsx";
import type { Summary } from "./scope.ts";
import Trash from "./Trash.tsx";

type Overview = Calls["overview"]["output"];
type Props = { space: Summary; me: string; update: (space: Summary) => void };
type Decision = { title: string; confirm: string; detail: string; apply: () => Promise<unknown> };

function Participants({
  room,
  people,
  me,
  reload,
}: {
  room: Overview;
  people: Person[];
  me: string;
  reload: () => void;
}) {
  const [choice, choose] = useState<Decision>();
  const [pick, setPick] = useState<"add" | "appoint">();
  const id = room.id;
  const visible = room.private ? room.members : room.managers;
  function change(person: Person, operation: "add" | "appoint" | "remove" | "dismiss") {
    setPick(undefined);
    const member = person.id;
    const self = me === member;
    const name = person.realName;
    const effect = {
      add: ["添加成员", "确认添加", "将可阅读此空间的全部历史内容。"],
      appoint: ["设为空间负责人", "确认设置", "将可管理此空间的内容、成员和归档。"],
      remove: ["移出空间", "确认移出", "将立即失去此空间的访问权限。"],
      dismiss: [
        self ? "辞去空间负责人" : "取消空间负责人",
        self ? "确认辞去" : "确认取消",
        "将失去此空间的管理权限，仍可阅读。",
      ],
    }[operation];
    choose({
      title: effect[0],
      confirm: effect[1],
      detail: name + effect[2],
      apply: () =>
        operation === "add" || operation === "remove"
          ? call("membership", { id, member, add: operation === "add" })
          : call("manager", { id, member, appoint: operation === "appoint" }),
    });
  }
  const available = people.filter((p) => !visible.includes(p.id));
  return (
    <section>
      <div className="row wrap">
        <h3>{room.private ? "空间成员" : "空间负责人"}</h3>
        {room.steward && (!room.private || !room.archived) && (
          <button
            type="button"
            className="end link"
            onClick={() => setPick(room.private ? "add" : "appoint")}
          >
            {room.private ? "添加成员" : "设置空间负责人"}
          </button>
        )}
      </div>
      {!visible.length && <p className="muted">由组织管理员管理。</p>}
      {people
        .filter((p) => visible.includes(p.id))
        .map((person) => {
          const manager = room.managers.includes(person.id);
          const self = person.id === me;
          return (
            <div className="list-row row wrap" key={person.id}>
              <strong>{person.realName}</strong>
              {person.displayName && <span>{person.displayName}</span>}
              {manager && <small>空间负责人</small>}
              {room.steward && (
                <div className="end row wrap">
                  {manager ? (
                    <button type="button" onClick={() => change(person, "dismiss")}>
                      {self ? "辞去空间负责人" : "取消空间负责人"}
                    </button>
                  ) : (
                    <button
                      aria-label={`设${person.realName}为空间负责人`}
                      type="button"
                      onClick={() => change(person, "appoint")}
                    >
                      设为空间负责人
                    </button>
                  )}
                  {room.private && !self && (
                    <button type="button" onClick={() => change(person, "remove")}>
                      移出空间
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      {pick && (
        <Picker
          title={pick === "add" ? "添加成员" : "设置空间负责人"}
          people={available}
          close={() => setPick(undefined)}
          select={(person) => change(person, pick)}
        />
      )}
      {choice && (
        <Confirm
          {...choice}
          close={() => choose(undefined)}
          accept={async () => {
            await choice.apply();
            reload();
          }}
        >
          <p>{choice.detail}</p>
        </Confirm>
      )}
    </section>
  );
}

function Lifecycle({ room, reload }: { room: Overview; reload: () => void }) {
  const [dialog, setDialog] = useState("");
  const close = () => setDialog("");
  const task = useTask();
  const id = room.id;
  const archive = room.archived ? "取消归档" : "归档空间";
  return (
    <section className="block row wrap">
      {room.steward && !room.commons && (
        <>
          {!room.private && !room.archived && (
            <button type="button" onClick={() => setDialog("改为私密空间")}>
              改为私密空间
            </button>
          )}
          {dialog === "改为私密空间" && <Conversion id={id} close={close} />}
          <button type="button" className="cap" onClick={() => setDialog(archive)}>
            {archive}
          </button>
          {room.archived && (
            <button type="button" onClick={() => setDialog("永久删除空间")}>
              永久删除空间
            </button>
          )}
        </>
      )}
      {room.private && (
        <button type="button" className="end" onClick={() => setDialog("退出空间")}>
          退出空间
        </button>
      )}
      {dialog === "归档空间" && (
        <Confirm
          title={`归档空间 · ${room.name}`}
          confirm="确认归档"
          close={close}
          accept={async () => {
            await call("archive", { id, archive: true });
            reload();
          }}
        >
          <p>归档后可以阅读和下载。要修改内容或添加成员，请先取消归档。</p>
        </Confirm>
      )}
      {dialog === "取消归档" && (
        <Dialog title="取消归档" close={close}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get("name") ?? room.name);
              task.run(async () => {
                await call("archive", { id, archive: false, name });
                close();
                reload();
              });
            }}
          >
            {!room.private && (
              <label>
                空间名称
                <input name="name" defaultValue={room.name} required maxLength={56} />
              </label>
            )}
            <ErrorText message={task.error} />
            <div className="row">
              <button className="end" type="button" onClick={close}>
                取消
              </button>
              <button type="submit" disabled={task.busy} className="primary">
                确认取消归档
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {dialog === "永久删除空间" && (
        <Confirm
          title={`永久删除空间 · ${room.name}`}
          confirm="确认永久删除"
          close={close}
          accept={async () => {
            await call("dispose", { id, confirm: true, blind: false });
            location.replace("/spaces");
          }}
        >
          <p className="error">
            此空间的帖子、网盘和回收站将全部永久删除，无法恢复。其他空间的副本会保留。
          </p>
        </Confirm>
      )}
      {dialog === "退出空间" && (
        <Confirm
          title={`退出空间 · ${room.name}`}
          confirm="确认退出"
          close={close}
          accept={async () => {
            await call("leave", { id, confirm: room.members.length === 1 });
            location.replace("/");
          }}
        >
          {room.members.length === 1 ? (
            <p className="error">你是最后一位成员。退出后空间将永久无法访问，无法重新加入。</p>
          ) : (
            <p>退出后将无法访问此空间。再次加入需要空间负责人重新添加你。</p>
          )}
        </Confirm>
      )}
    </section>
  );
}

export default function Management(props: Props) {
  if (new URLSearchParams(location.search).has("trash")) return <Trash space={props.space} />;
  return <OverviewPanel {...props} />;
}

function OverviewPanel({ space, me, update }: Props) {
  const detail = useLoad("overview", { id: space.id });
  const directory = useLoad("directory", {});
  const task = useTask();
  const [editing, edit] = useState<Overview>();
  const [current, setCurrent] = useState<Overview>();
  const room = current ?? detail.data;
  if (!room)
    return detail.error ? <ErrorText message={detail.error} retry={detail.reload} /> : <Loading />;
  const id = room.id;
  const reload = () =>
    task.run(async () => {
      const result = await call("overview", { id });
      setCurrent(result);
      update(result);
    });
  return (
    <div className="stack">
      <div className="row">
        <h3>空间概况</h3>
        {room.steward && !room.archived && !editing && (
          <button type="button" className="link end" onClick={() => edit(room)}>
            编辑空间
          </button>
        )}
      </div>
      {room.bytes !== undefined && <p className="muted">已用空间　{fileSize(room.bytes)}</p>}
      {editing ? (
        <form
          className="stack short"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            task.run(async () => {
              await call("editSpace", {
                id,
                version: editing.version,
                name: String(form.get("name")),
                description: String(form.get("description")),
              });
              const result = await call("overview", { id });
              setCurrent(result);
              update(result);
              edit(undefined);
            });
          }}
        >
          <label>
            空间名称
            <input
              name="name"
              required
              maxLength={56}
              defaultValue={editing.name}
              readOnly={room.commons}
            />
          </label>
          <label>
            简介
            <textarea name="description" defaultValue={editing.description} maxLength={280} />
          </label>
          <div className="row">
            <button className="primary" type="submit" disabled={task.busy}>
              保存
            </button>
            <button type="button" onClick={() => edit(undefined)}>
              取消
            </button>
          </div>
        </form>
      ) : (
        room.description && <p>{room.description}</p>
      )}
      <ErrorText message={task.error} retry={reload} />
      <ErrorText message={directory.error} retry={directory.reload} />
      {directory.data && (
        <Participants room={room} people={directory.data} me={me} reload={reload} />
      )}
      <a href="?tab=manage&trash=1">回收站</a>
      <Lifecycle room={room} reload={reload} />
    </div>
  );
}
