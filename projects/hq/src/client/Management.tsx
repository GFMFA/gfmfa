import { useEffectEvent, useLayoutEffect, useState } from "react";
import type { Calls } from "../http.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, Dialog, ErrorText, Loading } from "./Controls.tsx";
import Conversion from "./Conversion.tsx";
import { memberLabel, type Person, Picker } from "./Picker.tsx";
import { Identity } from "./Profiles.tsx";
import { useLocation } from "./router.ts";
import { useReturnScroll } from "./session.ts";
import Trash from "./Trash.tsx";
import type { Summary } from "./ui.tsx";
import { fileSize } from "./ui.tsx";
import "./governance.css";
import "./identity.css";

type Overview = Calls["overview"]["output"];
type Props = { space: Summary; me: string; update: (space: Summary) => void };
type Decision = {
  title: string;
  confirm: string;
  member: string;
  detail: string;
  apply: () => Promise<unknown>;
};

function soleManager(room: Overview) {
  return room.private && room.steward && room.managers.length === 1;
}

function handover(room: Overview) {
  return room.archived
    ? "如需交接，请先取消归档，再添加成员并将对方设为空间负责人。"
    : "如需交接，请先添加成员，再将对方设为空间负责人。";
}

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
  const subject = choice && people.find((person) => person.id === choice.member);
  if (choice && !subject) choose(undefined);
  const id = room.id;
  const visible = room.private ? room.members : room.managers;
  function change(person: Person, operation: "add" | "appoint" | "remove" | "dismiss") {
    setPick(undefined);
    const member = person.id;
    const self = me === member;
    const effect = {
      add: ["添加成员", "确认添加", `添加后，此成员可立即查看“${room.name}”的全部历史内容。`],
      appoint: ["设为空间负责人", "确认设置", `此成员将能管理“${room.name}”的内容、成员和归档。`],
      remove: ["移出空间", "确认移出", `此成员将立即失去“${room.name}”的访问权限。`],
      dismiss: [
        self ? "辞去空间负责人" : "取消空间负责人",
        self ? "确认辞去" : "确认取消",
        `${self ? "你" : "此成员"}将失去“${room.name}”的管理权限，仍可阅读。`,
      ],
    }[operation];
    choose({
      title: effect[0],
      confirm: effect[1],
      member,
      detail: effect[2],
      apply: () =>
        operation === "add" || operation === "remove"
          ? call("membership", { id, member, add: operation === "add" })
          : call("manager", { id, member, appoint: operation === "appoint" }),
    });
  }
  const available = people.filter((p) => !visible.includes(p.id));
  return (
    <section className="participants">
      <div className="row wrap">
        <h3>
          {room.private ? "空间成员" : "空间负责人"}{" "}
          {!!visible.length && <small>{visible.length} 人</small>}
        </h3>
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
      {soleManager(room) && (
        <p className="handover">
          {room.members.length === 1
            ? `空间里只有你一人。${handover(room)}`
            : "你是唯一的空间负责人。辞去职责或退出前，请先将另一位成员设为空间负责人。"}
        </p>
      )}
      {people
        .filter((p) => visible.includes(p.id))
        .map((person) => {
          const manager = room.managers.includes(person.id);
          const self = person.id === me;
          return (
            <div className="list-row participant" key={person.id}>
              <Identity person={person}>
                {manager && room.private && <small>空间负责人</small>}
                {self && <small>你</small>}
              </Identity>
              {room.steward && !(self && soleManager(room)) && (
                <div className="row wrap participant-actions">
                  {manager ? (
                    <button type="button" onClick={() => change(person, "dismiss")}>
                      {self ? "辞去空间负责人" : "取消空间负责人"}
                    </button>
                  ) : (
                    <button
                      aria-label={`设${memberLabel(person)}为空间负责人`}
                      type="button"
                      onClick={() => change(person, "appoint")}
                    >
                      设为空间负责人
                    </button>
                  )}
                  {room.private && !self && (
                    <button
                      type="button"
                      aria-label={`将${memberLabel(person)}移出空间`}
                      onClick={() => change(person, "remove")}
                    >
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
      {choice && subject && (
        <Confirm
          {...choice}
          close={() => choose(undefined)}
          accept={async () => {
            await choice.apply();
            reload();
          }}
        >
          <div className="decision-subject">
            <Identity person={subject} />
          </div>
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
  const canLeave = room.private && (!soleManager(room) || room.members.length === 1);
  return (
    <section className="block row wrap space-actions">
      {room.steward && !room.commons && (
        <>
          {!room.private && !room.archived && (
            <button type="button" onClick={() => setDialog("改为私密空间")}>
              改为私密空间
            </button>
          )}
          {dialog === "改为私密空间" && <Conversion id={id} name={room.name} close={close} />}
          <button type="button" onClick={() => setDialog(archive)}>
            {archive}
          </button>
          {room.archived && (
            <button type="button" className="destructive" onClick={() => setDialog("永久删除空间")}>
              永久删除空间
            </button>
          )}
        </>
      )}
      {canLeave && (
        <button type="button" className="end destructive" onClick={() => setDialog("退出空间")}>
          退出空间
        </button>
      )}
      {dialog === "归档空间" && (
        <Confirm
          title="归档空间"
          confirm="确认归档"
          close={close}
          accept={async () => {
            await call("archive", { id, archive: true });
            reload();
          }}
        >
          <strong className="decision-subject">{room.name}</strong>
          <p>归档后仍可阅读和下载。要修改内容或添加成员，请先取消归档。</p>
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
            {room.private && <strong className="decision-subject">{room.name}</strong>}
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
          destructive
          title="永久删除空间"
          confirm="确认永久删除"
          close={close}
          accept={async () => {
            await call("dispose", { id, confirm: true, blind: false });
            location.replace("/spaces");
          }}
        >
          <strong className="decision-subject">{room.name}</strong>
          <p>此空间的帖子、网盘和回收站将全部永久删除，无法恢复。</p>
          <p>其他空间的独立副本会保留。</p>
        </Confirm>
      )}
      {canLeave && dialog === "退出空间" && (
        <Confirm
          destructive={room.members.length === 1}
          title="退出空间"
          confirm="确认退出"
          close={close}
          accept={async () => {
            await call("leave", { id, confirm: room.members.length === 1 });
            location.replace("/");
          }}
        >
          <strong className="decision-subject">{room.name}</strong>
          {room.members.length === 1 ? (
            <>
              <p className="error">
                你是最后一位成员。退出后，此空间将永久无法访问，任何人都不能再加入。
              </p>
              <p>{handover(room)}</p>
            </>
          ) : (
            <p>退出后将无法访问此空间。再次加入需要空间负责人重新添加你。</p>
          )}
        </Confirm>
      )}
    </section>
  );
}

export default function Management(props: Props) {
  const loc = useLocation();
  if (new URLSearchParams(loc.search).has("trash")) return <Trash space={props.space} />;
  return <OverviewPanel {...props} />;
}

function OverviewPanel({ space, me, update }: Props) {
  const detail = useLoad("overview", { id: space.id });
  const directory = useLoad("directory", {});
  const task = useTask();
  const [editing, edit] = useState<Overview>();
  const room = detail.data;
  useReturnScroll(!!room && !!directory.data);
  const reflect = useEffectEvent((latest: Overview) => {
    if (
      latest.name !== space.name ||
      latest.archived !== space.archived ||
      latest.steward !== space.steward
    )
      update({ ...latest, following: space.following });
  });
  useLayoutEffect(() => {
    if (room) reflect(room);
  }, [room]);
  if (!room)
    return detail.error ? (
      <ErrorText message={detail.error} retry={detail.reload} />
    ) : (
      <Loading layout="settings" />
    );
  const id = room.id;
  const reload = detail.reload;
  return (
    <div className="stack space-management">
      <div className="row">
        <h3>空间概况</h3>
        {room.steward && !room.archived && !editing && (
          <button type="button" className="link end" onClick={() => edit(room)}>
            编辑空间
          </button>
        )}
      </div>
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
              reload();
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
        <p className="space-description">
          {room.description ||
            (room.private
              ? "加入空间的成员可以查看全部历史内容。"
              : room.commons
                ? "每位成员都会自动加入广场。"
                : "组织中的所有成员都能查看这个空间。")}
        </p>
      )}
      <ErrorText message={task.error} retry={reload} />
      <ErrorText message={detail.error && `未能刷新空间概况。${detail.error}`} retry={reload} />
      <div className="row space-storage">
        {room.bytes !== undefined && (
          <p className="muted">
            已用空间　<span className="time">{fileSize(room.bytes)}</span>
          </p>
        )}
        <a className="end link" href="?tab=manage&trash=1">
          回收站
        </a>
      </div>
      <ErrorText message={directory.error} retry={directory.reload} />
      {directory.data && (
        <Participants room={room} people={directory.data} me={me} reload={reload} />
      )}
      {(room.private || (room.steward && !room.commons)) && (
        <Lifecycle room={room} reload={reload} />
      )}
    </div>
  );
}
