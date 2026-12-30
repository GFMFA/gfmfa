import { createContext, type ReactNode, useContext, useState } from "react";
import type { Prose } from "../content.ts";
import type { Calls } from "../http.ts";
import type { Entry } from "../records.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Blocks, ReadContext, Text } from "./Blocks.tsx";
import { Confirm, Dialog, ErrorText, hidePopover, MoreIcon, Popover } from "./Controls.tsx";
import { historicalName } from "./Profiles.tsx";
import { formatDate, glideHandlers, Icon, type Summary } from "./ui.tsx";

const choices = ["👍", "👀", "❤", "🎉", "🤔"];
const Toggle = createContext((symbol: string) => {
  void symbol;
});

type ResponseProps = {
  entry: Entry;
  reading: Calls["readPost"]["output"];
  me: string;
  disabled?: boolean;
  children: ReactNode;
};

export function Responses({ entry, reading, me, disabled, children }: ResponseProps) {
  const [pending, set] = useState<{ through: number; values: Record<string, boolean> }>();
  const changes = pending?.through === reading.through ? pending.values : {};
  const setChanges = (values: Record<string, boolean>) => set({ values, through: reading.through });
  const [retry, setRetry] = useState("");
  const task = useTask();
  const rows = reading.reactions.filter((r) => r.entry === entry.id);
  const active = (symbol: string) =>
    changes[symbol] ?? rows.some((r) => r.member === me && r.symbol === symbol);
  function toggle(symbol: string) {
    const was = active(symbol);
    task.run(async () => {
      setChanges({ ...changes, [symbol]: !was });
      try {
        await call("react", { id: entry.id, symbol, active: !was });
      } catch (error) {
        setRetry(symbol);
        setChanges(changes);
        throw error;
      }
    });
  }
  return (
    <Toggle.Provider value={toggle}>
      {children}
      <div className="responses row wrap">
        {choices.map((symbol) => {
          const people = rows
            .filter((r) => r.symbol === symbol && r.member !== me)
            .map((r) => r.member);
          if (active(symbol)) people.push(me);
          if (!people.length) return null;
          const users = people
            .map((id) => historicalName(reading.bylines[id].name, reading.bylines[id].active))
            .join("、");
          return (
            <button
              type="button"
              className="cap"
              key={symbol}
              disabled={disabled || task.busy}
              aria-pressed={active(symbol)}
              onClick={() => toggle(symbol)}
            >
              {symbol} {users}
            </button>
          );
        })}
      </div>
      <ErrorText message={task.error} retry={() => toggle(retry)} />
    </Toggle.Provider>
  );
}

export function ReactionPicker() {
  const toggle = useContext(Toggle);
  const glide = glideHandlers("button:enabled");
  return (
    <Popover
      label="表情回应"
      className="reaction-pick"
      caption={
        <Icon
          d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M6 5v2m4-2v2M5 9q3 4 6 0"
          size={18}
          width={1.15}
        />
      }
    >
      <span className="reactions row glide-x" {...glide}>
        {choices.map((symbol) => (
          <button
            key={symbol}
            type="button"
            onClick={(e) => {
              hidePopover(e);
              toggle(symbol);
            }}
          >
            {symbol}
          </button>
        ))}
      </span>
    </Popover>
  );
}

export function Checklist({
  entry,
  prose,
  reload,
}: {
  entry: Entry;
  prose: Prose;
  reload: () => void;
}) {
  const [pending, setPending] = useState<Prose>();
  const [retry, setRetry] = useState(0);
  const task = useTask();
  function toggle(index: number) {
    const next = {
      ...prose,
      data: prose.data.map((item, i) =>
        i === index && item.kind === "check" ? { ...item, checked: !item.checked } : item,
      ),
    };
    task.run(async () => {
      setPending(next);
      try {
        await call("revise", {
          id: entry.id,
          version: entry.version,
          blocks: entry.blocks.map((b) => (b.id === prose.id ? next : b)),
        });
        reload();
      } catch (error) {
        setPending(undefined);
        setRetry(index);
        throw error;
      }
    });
  }
  return (
    <>
      <Text prose={pending ?? prose} toggle={pending ? undefined : toggle} />
      <ErrorText message={task.error} retry={() => toggle(retry)} />
    </>
  );
}

export function Versions({
  entry,
  space,
  close,
}: {
  space: Summary;
  entry: Entry;
  close: () => void;
}) {
  const reading = useContext(ReadContext);
  const { data, error, reload } = useLoad("history", { id: entry.id });
  const [version, select] = useState(entry.version - 1);
  return (
    <Dialog dismissOnOutside title="编辑记录" close={close}>
      <div className="stack">
        <ErrorText message={error} retry={reload} />
        {data && (
          <ReadContext.Provider
            value={{
              bylines: data.bylines,
              targets: data.targets,
              jump(id) {
                close();
                reading?.jump(id);
              },
            }}
          >
            <label>
              比较版本
              <select value={version} onChange={(e) => select(Number(e.target.value))}>
                {data.versions.slice(0, -1).map((row) => (
                  <option key={row.version} value={row.version}>
                    第 {row.version} 版
                  </option>
                ))}
              </select>
            </label>
            <div className="versions">
              {data.versions
                .filter((row) => row.version === version || row === data.versions.at(-1))
                .map((row) => (
                  <section key={row.version}>
                    <small>
                      {row === data.versions.at(-1) ? "当前版本" : `第 ${row.version} 版`} ·{" "}
                      {formatDate(row.edited ?? row.created)}
                    </small>
                    {row.title && <h3>{row.title}</h3>}
                    <Blocks
                      space={space}
                      blocks={row.blocks}
                      links={data.links}
                      assets={data.assets}
                    />
                  </section>
                ))}
            </div>
          </ReadContext.Provider>
        )}
        <button className="end" type="button" onClick={close}>
          关闭
        </button>
      </div>
    </Dialog>
  );
}

interface ActionProps {
  entry: Entry;
  space: Summary;
  me: string;
  reading: Calls["readPost"]["output"];
  govern?: boolean;
  edit?: () => void;
  reload: () => void;
}

function available({ entry, space, me, reading, govern }: Omit<ActionProps, "reload">) {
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

export function Actions(props: ActionProps) {
  const actions = available(props);
  if (!actions) return null;
  const { post, target } = actions;
  // Never reuse a confirmation after its subject or the action's meaning changes.
  const key = [target.id, props.entry.version, !!post.locked, props.space.steward].join(":");
  return <Menu key={key} {...props} actions={actions} />;
}

function dialogCopy(action: "lock" | Removal, entry: Entry, actions: Options) {
  const { post, opening, whole, label, remove, change } = actions;
  const heading = entry.title || entry.summary;
  if (action === "lock") {
    return {
      destructive: false,
      title: change,
      confirm: post.locked ? "确认解锁" : "确认锁定",
      subject: heading || (entry.unavailable ? "主帖内容不可用" : "当前帖子"),
      body: post.locked
        ? "解锁后成员可以继续回复和编辑。"
        : "锁定后仍可阅读和引用，暂时不能回复、编辑或添加表情回应。",
    };
  }
  const permanent = action === "erase";
  return {
    destructive: permanent,
    title: permanent ? "立即永久删除" : remove,
    confirm: permanent ? "确认永久删除" : remove === "撤回主帖内容" ? "确认撤回" : "确认移入",
    subject: heading ? `${label} · ${heading}` : label,
    body: permanent
      ? `${whole ? "帖子和全部回复（包括回收站中的回复）" : "此内容"}及其历史版本将永久删除，无法恢复。独立副本会保留。`
      : `${whole ? "帖子和回复将一同移入回收站。" : opening ? "标题、正文和编辑记录将隐藏，已有回复会保留。" : "其他回复会保留。"}30 天内可在回收站恢复。`,
  };
}

function Menu({ entry, space, edit, reload, govern, actions }: ActionProps & { actions: Options }) {
  const [action, choose] = useState<"lock" | Removal>();
  const [reason, setReason] = useState("");
  const task = useTask();
  const { post, opening, author, whole, owns, target, remove, change } = actions;
  const pin = () =>
    task.run(async () => {
      await call("pin", { id: post.id, pinned: !post.pinned });
      reload();
    });
  const close = () => {
    choose(undefined);
    setReason("");
  };
  const option = (name: string, apply: () => void, danger = false) => (
    <button
      type="button"
      className={danger ? "warn" : undefined}
      onClick={(e) => {
        hidePopover(e);
        apply();
      }}
    >
      {name}
    </button>
  );
  const copy = action ? dialogCopy(action, entry, actions) : null;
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
      {action && copy && (
        <Confirm
          destructive={copy.destructive}
          title={copy.title}
          confirm={copy.confirm}
          close={close}
          accept={async () => {
            if (action === "lock")
              await call("lock", { id: post.id, locked: !post.locked, reason });
            else if (action === "erase")
              await call("erase", { ...target, fromTrash: false, confirm: true });
            else await call("trash", { ...target, reason });
            if (action !== "lock" && whole) location.assign(location.pathname);
            else reload();
          }}
        >
          <strong className="decision-subject">{copy.subject}</strong>
          <p>{copy.body}</p>
          {(action === "lock" || (action === "trash" && !author)) && (
            <label>
              原因 <small>{action === "lock" ? "选填" : "选填，仅通知受影响的作者"}</small>
              <input value={reason} maxLength={160} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
        </Confirm>
      )}
    </>
  );
}
