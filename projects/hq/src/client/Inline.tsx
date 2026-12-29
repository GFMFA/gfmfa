import { createContext, useContext } from "react";
import type { Inline } from "../content.ts";
import type { Calls } from "../http.ts";
import { Popover } from "./Controls.tsx";
import { historicalName } from "./Profiles.tsx";

export const DraftLabels = createContext<Map<string, string> | null>(null);

export const ReadContext = createContext<
  (Pick<Calls["readPost"]["output"], "targets" | "bylines"> & { jump: (id: string) => void }) | null
>(null);

export function Token({ item }: { item: Extract<Inline, { kind: "citation" | "mention" }> }) {
  const reading = useContext(ReadContext);
  const labels = useContext(DraftLabels);
  if (labels)
    return (
      <span className="semantic">
        {labels.get(item.kind === "mention" ? item.member : item.entry) ?? "此内容不可用"}
      </span>
    );
  if (!reading) return "此内容不可用";
  if (item.kind === "mention") {
    const member = reading.bylines[item.member];
    return member ? (
      <span className="semantic">
        @{member.name}
        {!member.active && " 已停用"}
      </span>
    ) : (
      "此内容不可用"
    );
  }
  return <EntryPreview id={item.entry} />;
}

export function EntryPreview({ id, reply = false }: { id: string; reply?: boolean }) {
  const reading = useContext(ReadContext);
  const entry = reading?.targets[id];
  if (!reading || !entry) return reply ? "回复 此内容不可用" : "此内容不可用";
  const author = reading.bylines[entry.author];
  return (
    <Popover
      label={`${reply ? "查看回复对象" : "帖内引用"} #${entry.seq}`}
      preview
      className={reply ? "link reply-target" : "semantic"}
      caption={`${reply ? "回复 " : ""}#${entry.seq}`}
    >
      <span className="preview">
        <small>
          {historicalName(author.name, author.active)} · #{entry.seq}
        </small>
        <span>{entry.summary}</span>
        <button
          type="button"
          className="link"
          onClick={(e) => {
            e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
            reading.jump(entry.id);
          }}
        >
          跳到 #{entry.seq}
        </button>
      </span>
    </Popover>
  );
}
