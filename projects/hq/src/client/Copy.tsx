import { useContext, useState } from "react";
import type { Asset } from "../handles.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { Folders } from "./Folders.tsx";
import { type Summary, spacePath, VisibleSpaces } from "./scope.ts";

function Preview({
  asset,
  name,
  destination,
  close,
  complete,
}: {
  asset: Asset;
  name: string;
  destination: Summary;
  close: () => void;
  complete: (path: string) => void;
}) {
  const [parent, open] = useState<string>();
  const [operation] = useState(crypto.randomUUID.bind(crypto));
  const [expanded, show] = useState(false);
  const target = { space: destination.id, handle: asset.id };
  const preview = useLoad("copyPlan", target);
  const task = useTask();
  const plan = preview.data;
  return (
    <>
      <div>
        <button
          type="button"
          className="link"
          aria-expanded={expanded}
          onClick={() => show(!expanded)}
        >
          {expanded ? "收起目录" : "选择文件夹"}
        </button>
        {!expanded && !parent && <small>网盘首页</small>}
        {(expanded || parent) && (
          <Folders
            collapsed={!expanded}
            key={parent}
            space={destination.id}
            parent={parent}
            open={open}
          />
        )}
      </div>
      {plan?.wider ? (
        <strong className="error">目标空间全员可见。即使原件被永久删除，副本仍会保留。</strong>
      ) : (
        plan && <small>将在“{plan.destination}”创建独立副本。</small>
      )}
      <ErrorText
        message={task.error || preview.error}
        retry={preview.error ? preview.reload : undefined}
      />
      <div className="row">
        <button className="end" type="button" onClick={close}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={task.busy || !plan || !name.trim()}
          onClick={() =>
            task.run(async () => {
              if (!plan) return;
              try {
                const result = await call("copy", {
                  ...target,
                  name,
                  parent,
                  operation,
                  audience: plan.audience,
                  confirmed: plan.wider,
                });
                complete(
                  spacePath(destination.id) +
                    "?tab=drive" +
                    (parent ? `&folder=${parent}` : "") +
                    "&item=" +
                    result.id,
                );
              } catch (error) {
                preview.reload();
                throw error;
              }
            })
          }
        >
          确认复制
        </button>
      </div>
    </>
  );
}

export function Copy({
  asset,
  current,
  copied,
  compact,
}: {
  asset: Asset;
  current: Summary;
  compact?: boolean;
  copied?: (link: string) => void;
}) {
  const visible = useContext(VisibleSpaces);
  const [name, rename] = useState("");
  const [selected, select] = useState("");
  const [link, go] = useState("");
  const close = () => select("");
  const spaces = selected ? visible.filter((space) => !space.archived) : [];
  const destination = spaces.find((space) => space.id === selected);
  return (
    <>
      <button
        type="button"
        className={compact ? "copy-photo" : "link"}
        title={compact ? "复制到网盘" : undefined}
        aria-label="复制到网盘"
        onClick={(e) => {
          e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
          rename(asset.name);
          select(current.archived ? "commons" : current.id);
        }}
      >
        {compact ? (
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M17.5 12v4.5h-15v-12H8l2 2h1M15 3v7m-3-3 3 3 3-3" />
          </svg>
        ) : (
          "复制到网盘"
        )}
      </button>
      {link && <a href={link}>查看副本</a>}
      {destination && (
        <Dialog title="复制到网盘" close={close}>
          <div className="stack">
            <strong className="decision-subject">{asset.name}</strong>
            <label>
              目标空间
              <select value={selected} onChange={(e) => select(e.target.value)}>
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                    {space.private ? "（私密）" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              副本名称
              <input
                value={name}
                onChange={(e) => rename(e.target.value)}
                maxLength={240}
                required
              />
            </label>
            <Preview
              name={name}
              asset={asset}
              key={selected}
              destination={destination}
              close={close}
              complete={(href) => {
                close();
                (copied ?? go)(href);
              }}
            />
          </div>
        </Dialog>
      )}
    </>
  );
}
