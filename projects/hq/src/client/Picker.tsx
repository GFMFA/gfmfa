import { useState } from "react";
import type { Calls } from "../http.ts";
import { matches } from "../recognition.ts";
import { Dialog } from "./Controls.tsx";
import { Avatar } from "./Profiles.tsx";

export type Person = Calls["directory"]["output"][number];

export function Identity({ person }: { person: Person }) {
  return (
    <>
      <span className="row">
        <Avatar name={person.displayName || person.realName} id={person.avatar} />
        {person.displayName && `${person.displayName} · `}
        {person.realName}
        {person.orgAdmin && "　组织管理员"}
      </span>
      {person.bio && <small>{person.bio}</small>}
    </>
  );
}

export function Picker({
  title,
  people,
  select,
  close,
}: {
  title: string;
  people: Person[];
  select: (p: Person) => void;
  close: () => void;
}) {
  const [query, search] = useState("");
  const results = people.filter((p) => matches(p, query));
  return (
    <Dialog title={title} close={close}>
      <div className="stack">
        <input
          type="search"
          aria-label="查找成员"
          placeholder="姓名、显示名或拼音"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="picker">
          {results.map((person) => (
            <button type="button" key={person.id} onClick={() => select(person)}>
              <Identity person={person} />
            </button>
          ))}
          {!results.length && <p>没有可选成员。</p>}
        </div>
        <button className="end" type="button" onClick={close}>
          取消
        </button>
      </div>
    </Dialog>
  );
}
