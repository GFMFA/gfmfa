import { useState } from "react";
import type { Calls } from "../http.ts";
import type { Entry } from "../records.ts";
import { call, useTask } from "./api.ts";
import { Confirm, ErrorText, MoreIcon, Popover } from "./Controls.tsx";
import type { Summary } from "./scope.ts";

interface Props {
  entry: Entry;
  space: Summary;
  me: string;
  reading: Calls["readPost"]["output"];
  govern?: boolean;
  edit?: () => void;
  reload: () => void;
}
function available({ entry, space, me, reading, govern }: Omit<Props, "reload">) {
  if (space.archived || (entry.author !== me && !space.steward)) return null;
  const { post, shared } = reading;
  const opening = entry.seq === 1;
  const author = entry.author === me;
  if (!govern && opening && space.steward && (!author || (post.locked && !shared))) return null;
  const whole = govern || (opening && !shared);
  const owns = !govern && (!opening || !space.steward || shared);
  const target = whole
    ? { kind: "post" as const, id: post.id }
    : { kind: "entry" as const, id: entry.id };
  const label = whole ? "整篇帖子" : opening ? "主帖内容" : `回复 #${entry.seq}`;
  const remove = !govern && opening && shared ? "撤回主帖内容" : "移入回收站";
  const change = post.locked ? "解锁帖子" : "锁定帖子";
  return { post, opening, author, whole, owns, target, label, remove, change };
}
type Options = NonNullable<ReturnType<typeof available>>;
type Removal = "trash" | "erase";

export function Actions(props: Props) {
  const actions = available(props);
  if (!actions) return null;
  const { post, target } = actions;
  // Never reuse a confirmation after its subject or the action's meaning changes.
  const key = [target.id, props.entry.version, !!post.locked, props.space.steward].join(":");
  return <Menu key={key} {...props} actions={actions} />;
}

function Menu({ entry, space, edit, reload, govern, actions }: Props & { actions: Options }) {
  const [action, choose] = useState<"lock" | Removal>();
  const [reason, setReason] = useState("");
  const task = useTask();
  const { post, opening, author, owns, remove, change } = actions;
  const pin = () =>
    task.run(async () => {
      await call("pin", { id: post.id, pinned: !post.pinned });
      reload();
    });
  function close() {
    choose(undefined);
    setReason("");
  }
  function option(name: string, apply: () => void, danger = false) {
    return (
      <button
        type="button"
        className={danger ? "warn" : undefined}
        onClick={(event) => {
          event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
          apply();
        }}
      >
        {name}
      </button>
    );
  }
  return (
    <>
      <Popover
        label={govern ? "帖子操作" : opening ? "主帖操作" : "回复操作"}
        caption={
          govern ? (
            <>
              <span>帖子</span>操作
            </>
          ) : (
            <MoreIcon />
          )
        }
        className={govern ? "more whole" : "more"}
      >
        {govern && option(post.pinned ? "取消置顶" : "置顶", pin)}
        {govern && option(change, () => choose("lock"))}
        {edit && author && !post.locked && option("编辑", edit)}
        {(govern || owns) &&
          (!post.locked || space.steward) &&
          option(remove, () => choose("trash"))}
        {(govern || owns) && option("立即永久删除", () => choose("erase"), true)}
      </Popover>
      <ErrorText message={task.error} retry={pin} />
      {action === "lock" ? (
        <Confirm
          title={change}
          confirm={post.locked ? "确认解锁" : "确认锁定"}
          close={close}
          accept={async () => {
            await call("lock", { id: post.id, locked: !post.locked, reason });
            reload();
          }}
        >
          <strong className="decision-subject">
            {entry.title || entry.summary || (entry.unavailable ? "主帖内容不可用" : "当前帖子")}
          </strong>
          <p>
            {post.locked
              ? "解锁后成员可以继续回复和编辑。"
              : "锁定后仍可阅读和引用，暂时不能回复、编辑或添加表情回应。"}
          </p>
          <label>
            原因 <small>选填</small>
            <input value={reason} maxLength={160} onChange={(e) => setReason(e.target.value)} />
          </label>
        </Confirm>
      ) : (
        action && (
          <Remove entry={entry} action={action} actions={actions} close={close} reload={reload} />
        )
      )}
    </>
  );
}

function Remove({
  action,
  entry,
  actions,
  close,
  reload,
}: {
  action: Removal;
  entry: Entry;
  actions: Options;
  close: () => void;
  reload: () => void;
}) {
  const [reason, setReason] = useState("");
  const permanent = action === "erase";
  const { author, whole, target, opening, label, remove } = actions;
  return (
    <Confirm
      destructive={permanent}
      title={permanent ? "立即永久删除" : remove}
      confirm={permanent ? "确认永久删除" : remove === "撤回主帖内容" ? "确认撤回" : "确认移入"}
      close={close}
      accept={async () => {
        if (permanent) await call("erase", { ...target, fromTrash: false, confirm: true });
        else await call("trash", { ...target, reason });
        if (whole) location.assign(location.pathname);
        else reload();
      }}
    >
      <strong className="decision-subject">
        {label}
        {(entry.title || entry.summary) && ` · ${entry.title || entry.summary}`}
      </strong>
      {permanent ? (
        <p>
          {whole ? "帖子和全部回复（包括回收站中的回复）" : "此内容"}
          及其历史版本将永久删除，无法恢复。独立副本会保留。
        </p>
      ) : (
        <p>
          {whole
            ? "帖子和回复将一同移入回收站。"
            : opening
              ? "标题、正文和编辑记录将隐藏，已有回复会保留。"
              : "其他回复会保留。"}
          30 天内可在回收站恢复。
        </p>
      )}
      {!permanent && !author && (
        <label>
          原因 <small>选填，仅通知受影响的作者</small>
          <input maxLength={160} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
    </Confirm>
  );
}
