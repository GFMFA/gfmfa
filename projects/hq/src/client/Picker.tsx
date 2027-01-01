import { type ReactNode, useState } from "react";
import type { Calls } from "../http.ts";
import { matches } from "../recognition.ts";
import { useLoad } from "./api.ts";
import { Dialog, ErrorText, MemberSearch } from "./Controls.tsx";
import { Identity } from "./Profiles.tsx";
import { glideHandlers } from "./ui.tsx";
import "./identity.css";

export type Person = Calls["directory"]["output"][number];

export function memberLabel(person: Pick<Person, "realName" | "displayName">) {
  return person.displayName ? `${person.displayName}（${person.realName}）` : person.realName;
}

function PrivateMentions({
  space,
  people,
  choice,
}: {
  space: string;
  people: Person[];
  choice: (person: Person) => ReactNode;
}) {
  const room = useLoad("overview", { id: space, usage: false });
  if (room.error) return <ErrorText message={room.error} retry={room.reload} />;
  if (!room.data) return <small role="status">正在读取空间成员…</small>;
  if (!room.data.private) return people.map(choice);
  const members = new Set(room.data.members);
  const inside = people.filter((p) => members.has(p.id));
  const outside = people.filter((p) => !members.has(p.id));
  return (
    <>
      {!!inside.length && (
        <fieldset className="mention-group">
          <legend>本空间成员</legend>
          {inside.map(choice)}
        </fieldset>
      )}
      {!!outside.length && (
        <fieldset className="mention-group">
          <legend>未加入空间，收不到提醒</legend>
          {outside.map(choice)}
        </fieldset>
      )}
    </>
  );
}

export function Picker({
  title,
  people,
  mentionSpace,
  select,
  close,
}: {
  title: string;
  people: Person[];
  mentionSpace?: string;
  select: (p: Person) => void;
  close: () => void;
}) {
  const [query, search] = useState("");
  const glide = glideHandlers("button:enabled");
  const results = people.filter((p) => matches(p, query));
  const choice = (person: Person) => (
    <button type="button" key={person.id} onClick={() => select(person)}>
      <Identity person={person} />
    </button>
  );
  return (
    <Dialog title={title} close={close}>
      <div className="stack">
        <MemberSearch value={query} onChange={search} />
        <div className="picker glide-y" {...glide}>
          {mentionSpace ? (
            <PrivateMentions space={mentionSpace} people={results} choice={choice} />
          ) : (
            results.map(choice)
          )}
          {!results.length && (
            <p className="muted">
              {people.length ? "没有找到成员，请换个名字或清空搜索。" : "没有可选成员。"}
            </p>
          )}
        </div>
        <button className="end" type="button" onClick={close}>
          取消
        </button>
      </div>
    </Dialog>
  );
}
