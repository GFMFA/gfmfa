import { useState } from "react";
import { matches } from "../recognition.ts";
import { useLoad } from "./api.ts";
import { ErrorText, Loading } from "./Controls.tsx";
import { Identity } from "./Profiles.tsx";
import { useReturnScroll } from "./session.ts";
import "./identity.css";

export default function Directory({ orgAdmin }: { orgAdmin: boolean }) {
  const list = useLoad("directory", {});
  useReturnScroll(!!list.data);
  const [query, setQuery] = useState("");
  const found = list.data?.filter((row) => matches(row, query));
  return (
    <div className="stack directory">
      <div className="row wrap identity-head">
        <h2>成员通讯录</h2>
        {found && <output>{found.length} 人</output>}
        {orgAdmin && (
          <a className="end" href="/admin">
            组织管理
          </a>
        )}
      </div>
      <input
        type="search"
        className="short"
        aria-label="查找成员"
        placeholder="姓名、显示名或拼音"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {!list.data && !list.error && <Loading layout="people" />}
      <ErrorText message={list.error} retry={list.reload} />
      {found?.length === 0 && (
        <p className="empty">
          没有找到成员。
          {query && (
            <button type="button" className="link" onClick={() => setQuery("")}>
              清空搜索
            </button>
          )}
        </p>
      )}
      <div>
        {found?.map((person) => (
          <div key={person.id} className="list-row">
            <Identity person={person} contacts={person.contacts} />
          </div>
        ))}
      </div>
    </div>
  );
}
