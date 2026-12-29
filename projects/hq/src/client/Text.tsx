import { createElement, type ReactNode } from "react";
import type { Inline, Prose, ProseLine } from "../content.ts";
import { Token } from "./Inline.tsx";

function word(item: Inline): ReactNode {
  if (item.kind === "web")
    return (
      <a href={item.url} target="_blank" rel="noreferrer">
        {item.label || item.url}
      </a>
    );
  if (item.kind !== "text") return <Token item={item} />;
  let text: ReactNode = item.text;
  for (const mark of item.marks ?? []) {
    text = createElement(
      { bold: "strong", italic: "em", strike: "s", code: "code" }[mark],
      null,
      text,
    );
  }
  return text;
}

function inline(content: Inline[]) {
  // Within an immutable revision, positions distinguish even identical words.
  const words = [];
  for (const [position, item] of content.entries())
    words.push(<span key={position}>{word(item)}</span>);
  return words;
}

function line(item: ProseLine, toggle?: () => void) {
  switch (item.kind) {
    case "heading":
      return createElement(`h${Math.max(2, item.level)}`, null, inline(item.content));
    case "quote":
      return <blockquote>{inline(item.content)}</blockquote>;
    case "code":
      return (
        <pre>
          <code>{item.text}</code>
        </pre>
      );
    case "check":
      return (
        <label className="choice">
          <input type="checkbox" checked={item.checked} disabled={!toggle} onChange={toggle} />
          {item.text}
        </label>
      );
    case "table": {
      const rows = [];
      for (const [index, row] of item.rows.entries()) {
        const Cell = index === 0 ? "th" : "td";
        const cells = [];
        for (const [column, cell] of row.entries()) {
          cells.push(
            <Cell key={column} style={{ textAlign: item.align?.[column] ?? undefined }}>
              {inline(cell)}
            </Cell>,
          );
        }
        rows.push(<tr key={index}>{cells}</tr>);
      }
      return (
        <table>
          <thead>{rows[0]}</thead>
          <tbody>{rows.slice(1)}</tbody>
        </table>
      );
    }
    default:
      // A single link can wrap with its sentence. Adjacent targets need separate hit boxes.
      return (
        <p
          className={
            item.content.filter((part) => part.kind === "web" || part.kind === "citation")
              .length === 1
              ? "single-target"
              : undefined
          }
        >
          {inline(item.content)}
        </p>
      );
  }
}

export function Text({ prose, toggle }: { prose: Prose; toggle?: (i: number) => void }) {
  const nodes: ReactNode[] = [];
  for (let index = 0; index < prose.data.length; index++) {
    const row = prose.data[index];
    if (row.kind === "bullet" || row.kind === "ordered") {
      const group = [];
      for (; index < prose.data.length; index++) {
        const item = prose.data[index];
        if (item.kind !== row.kind) break;
        group.push(<li key={index}>{inline(item.content)}</li>);
      }
      nodes.push(createElement(row.kind === "ordered" ? "ol" : "ul", { key: index - 1 }, group));
      index--;
    } else
      nodes.push(<div key={index}>{line(row, toggle ? toggle.bind(null, index) : undefined)}</div>);
  }
  return <div className="prose">{nodes}</div>;
}
