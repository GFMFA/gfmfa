import { useState } from "react";
import { matches } from "../recognition.ts";
import { useLoad } from "./api.ts";
import { ErrorText, Loading } from "./Controls.tsx";
import { Avatar } from "./Profiles.tsx";

export default function Directory({ orgAdmin }: { orgAdmin: boolean }) {
  const list = useLoad("directory", {});
  const [query, setQuery] = useState("");
  const found = list.data?.filter((row) => matches(row, query));
  return (
    <div className="stack">
      <div className="row wrap">
        <h2>成员通讯录</h2>
        {orgAdmin && (
          <a className="end" href="/admin">
            组织管理
          </a>
        )}
      </div>
      <input
        type="search"
        aria-label="查找成员"
        placeholder="姓名、显示名或拼音"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error} retry={list.reload} />
      {found?.length === 0 && <p className="muted">没有找到成员，请换个名字或拼音。</p>}
      <div>
        {found?.map((person) => (
          <div key={person.id} className="list-row row">
            <Avatar name={person.displayName || person.realName} id={person.avatar} />
            <div className="grow">
              <div className="row wrap">
                <strong>{person.displayName || person.realName}</strong>
                {person.displayName && <span>{person.realName}</span>}
                {person.orgAdmin && <span className="muted">组织管理员</span>}
              </div>
              {person.bio && <p>{person.bio}</p>}
              {person.contacts && <p className="muted">{person.contacts}</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
