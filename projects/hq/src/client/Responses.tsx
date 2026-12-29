import { createContext, type ReactNode, useContext, useState } from "react";
import type { Calls } from "../http.ts";
import type { Entry } from "../records.ts";
import { call, useTask } from "./api.ts";
import { ErrorText, Popover } from "./Controls.tsx";
import { historicalName } from "./Profiles.tsx";

const choices = ["👍", "👀", "❤", "🎉", "🤔"];
const Toggle = createContext((symbol: string) => {
  void symbol;
});
type Props = {
  entry: Entry;
  reading: Calls["readPost"]["output"];
  me: string;
  disabled?: boolean;
  children: ReactNode;
};

export function Responses({ entry, reading, me, disabled, children }: Props) {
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
  return (
    <Popover
      label="表情回应"
      className="reaction-pick"
      caption={
        <svg
          width="18"
          height="18"
          strokeWidth="1.15"
          viewBox="0 0 16 16"
          stroke="currentColor"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.5" />
          <path d="M6 5v2m4-2v2M5 9q3 4 6 0" />
        </svg>
      }
    >
      <span className="reactions row">
        {choices.map((symbol) => (
          <button
            key={symbol}
            type="button"
            onClick={(e) => {
              e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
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
