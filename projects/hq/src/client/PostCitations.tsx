import { type FocusEvent, useDeferredValue, useLayoutEffect, useRef } from "react";
import type { Entry } from "../records.ts";
import { useLoad } from "./api.ts";
import { ErrorText } from "./Controls.tsx";

const pageSize = 64;

export function PostCitations({
  post,
  before,
  entries,
  replyingTo,
  select,
}: {
  post: string;
  before?: number;
  entries: Entry[];
  replyingTo?: string;
  select: (entry: string, seq: number) => void;
}) {
  const list = useLoad("citations", { id: post, before });
  const available = (list.data ?? entries).toSorted((a, b) => b.seq - a.seq);
  const addressed = available.findIndex((row) => row.id === replyingTo);
  if (addressed > 0) available.unshift(...available.splice(addressed, 1));

  // Defer expansion only. Filtering the current result keeps a focused Entry mounted
  // while it remains eligible and removes withdrawn Entries immediately.
  const expanded = useDeferredValue(available.length > pageSize, false);
  const local = new Set(entries.map((row) => row.id));
  const visible = expanded
    ? available
    : available.filter((row, i) => i < pageSize || local.has(row.id));
  const pending = !list.ready || visible.length < available.length;
  const initialFocus = useRef<HTMLButtonElement>(null);
  function rememberFocus(event: FocusEvent<HTMLButtonElement>) {
    initialFocus.current = event.currentTarget;
  }
  useLayoutEffect(() => {
    const button = initialFocus.current;
    if (!list.ready || !button) return;
    if (document.activeElement === button) button.scrollIntoView({ block: "nearest" });
    if (!pending) initialFocus.current = null;
  }, [list.ready, pending]);

  const groups = Map.groupBy(visible, (row) =>
    row.id === replyingTo ? -1 : Math.floor((row.seq - 1) / pageSize),
  );
  return (
    <>
      <ErrorText message={list.error} retry={list.reload} />
      {Array.from(groups, ([id, rows]) => (
        <span
          className="citation-page"
          key={id}
          style={{ blockSize: `calc(${rows.length} * var(--citation-height))` }}
        >
          {rows.map((row) => (
            <button
              type="button"
              key={row.id}
              className="citation-option"
              aria-label={`引用 #${row.seq}`}
              onFocus={
                pending && local.has(row.id) && row.id !== replyingTo ? rememberFocus : undefined
              }
              onClick={() => select(row.id, row.seq)}
            >
              <span>#{row.seq}</span>
              <span>{row.summary}</span>
            </button>
          ))}
        </span>
      ))}
      {pending && !list.error && <span role="status">正在读取引用…</span>}
      {!pending && !available.length && !list.error && <span>没有可引用的内容。</span>}
    </>
  );
}
