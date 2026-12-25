import { ExternalLink } from "lucide-react";
import { useState } from "react";
import type { board } from "../src/boards.ts";
import { api, Heading, refresh, run, Skeleton, t, term, useData } from "./shared.tsx";

type Board = Awaited<ReturnType<typeof board>>;

export function Status({ number }: { number: number }) {
  const boards = useData<Board[]>("/boards");
  return boards?.map((view) =>
    view.cards
      .filter((c) => !c.external && c.content?.number === number)
      .map((card) => (
        <label className="inline-control" key={card.id}>
          <span>{view.title}</span>
          <select
            value={card.value?.optionId ?? ""}
            onChange={(event) => {
              const option = event.target.value;
              run(async () => {
                await api(`/status/${number}`, { item: card.id, project: view.number, option });
                refresh();
              });
            }}
          >
            <option disabled value="">
              -
            </option>
            {view.field.options.map((o) => (
              <option key={o.id} value={o.id}>
                {term(o.name)}
              </option>
            ))}
          </select>
        </label>
      )),
  );
}

function Lanes({ view }: { view: Board }) {
  const [active, pick] = useState(0);
  const columns = [...view.field.options, { id: "", name: t("No status") }];
  return (
    <>
      <h2>{view.title}</h2>
      <div className="segmented narrow">
        {columns.map((col, i) => (
          <button type="button" aria-pressed={i === active} key={col.id} onClick={() => pick(i)}>
            {term(col.name)}
          </button>
        ))}
      </div>
      <div className="lanes">
        {columns.map((col, i) => {
          const items = view.cards.filter((c) => (c.value?.optionId ?? "") === col.id);
          return (
            <section className={i === active ? "active" : ""} key={col.id}>
              <div className="lane-head">
                <h3>{term(col.name)}</h3>
                <span className="meta tabular">{items.length}</span>
              </div>
              {items.map((card) => (
                <a
                  key={card.id}
                  className="card"
                  href={card.external ? card.content?.url : `#issues/${card.content?.number}`}
                  target={card.external ? "_blank" : undefined}
                  rel="noreferrer"
                >
                  <div>{card.content?.title}</div>
                  {card.external && card.content?.url && (
                    <small className="row" style={{ margin: "6px 0 0", gap: 4 }}>
                      <ExternalLink size={12} />
                      {card.content.repository?.nameWithOwner}
                    </small>
                  )}
                </a>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}

export function Boards() {
  const data = useData<Board[]>("/boards");
  return (
    <>
      <Heading label="Boards" />
      {!data ? (
        <Skeleton variant="boards" />
      ) : data.length ? (
        data.map((view) => <Lanes key={view.id} view={view} />)
      ) : (
        <div className="sheet">
          <p className="empty-state">{t("No open boards")}</p>
        </div>
      )}
    </>
  );
}
