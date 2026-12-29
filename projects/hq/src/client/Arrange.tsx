import { useState } from "react";
import { reference } from "../projections.ts";
import type { useAttachments } from "./Attachments.tsx";
import { Dialog } from "./Controls.tsx";
import type { useDraft } from "./draft.ts";
import { copyText } from "./editor.ts";
import type { ResolvedLinks } from "./References.tsx";

export function Arrange({
  draft,
  picture,
  links,
  close,
}: {
  draft: ReturnType<typeof useDraft>;
  picture: ReturnType<typeof useAttachments>["picture"];
  links?: ResolvedLinks;
  close: () => void;
}) {
  const [items, order] = useState(draft.sequence);
  function move(from: number, to: number) {
    const next = items.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    order(next);
  }
  return (
    <Dialog title="调整顺序" close={close}>
      <div className="stack">
        <ol className="arrange-list">
          {items.map((part, index) => {
            const file = draft.uploads.find((row) => row.id === part.id);
            const view = draft.views.current.get(part.id);
            const label =
              file?.name ??
              (view
                ? copyText(view)
                : "type" in part && reference(part)
                  ? links?.[part.data.target]?.name
                  : undefined) ??
              "此内容不可用";
            return (
              <li className="row" key={part.id}>
                {file?.image && picture(file)}
                <span className="grow">
                  {label}
                  {file?.caption && <small>{file.caption}</small>}
                </span>
                {[-1, 1].map((step) => {
                  const dest = index + step;
                  return (
                    <button
                      key={step}
                      type="button"
                      disabled={dest < 0 || dest >= items.length}
                      aria-label={(step < 0 ? "上移" : "下移") + label.slice(0, 64)}
                      onClick={(e) => {
                        const item = e.currentTarget.parentElement;
                        move(index, dest);
                        requestAnimationFrame(() => item?.scrollIntoView({ block: "nearest" }));
                      }}
                    >
                      <svg
                        aria-hidden="true"
                        width="18"
                        height="18"
                        viewBox="0 0 18 18"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path
                          d="M9 15V3M3 9l6-6 6 6"
                          transform={step > 0 ? "rotate(180 9 9)" : undefined}
                        />
                      </svg>
                    </button>
                  );
                })}
              </li>
            );
          })}
        </ol>
        <div className="row">
          <button type="button" className="end" onClick={close}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              draft.reorder(items.map((item) => item.id));
              close();
            }}
          >
            完成
          </button>
        </div>
      </div>
    </Dialog>
  );
}
