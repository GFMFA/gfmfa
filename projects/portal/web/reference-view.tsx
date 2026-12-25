import { ArrowLeft, Images, LayoutGrid, Link2, MessageSquare, Table2 } from "lucide-react";
import { fromMarkdown } from "mdast-util-from-markdown";
import { type ReactNode, useMemo, useState } from "react";
import { ReferenceForm } from "./reference-form.tsx";
import { t } from "./shared.tsx";
import type { ContributionItem } from "./threads.tsx";
import "./reference-view.css";

type Part = { type: string; url?: string; value?: string; alt?: string | null; children?: Part[] };

function sourceLink(url: string) {
  if (
    !/^https?:\/\//i.test(url) ||
    url.startsWith("https://github.com/user-attachments/") ||
    url.startsWith(location.origin + "/assets/")
  )
    return;
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return parsed.href;
  } catch {
    // Ignore malformed source links in free-form comments.
  }
}

function isPicture(node: Part, url: string) {
  const prefix = location.origin + "/assets/";
  if (!url.startsWith(prefix) || !/^[\w-]+$/.test(url.slice(prefix.length))) return false;
  const name = node.alt || node.children?.[0]?.value || "";
  return node.type === "image" || /\.(png|jpe?g|webp|avif|gif)(?:\s|$)/i.test(name);
}

function summary(post: ContributionItem) {
  const images = new Set<string>();
  const links = new Set<string>();
  const text: string[] = [];
  function addSource(input: string) {
    const url = sourceLink(input);
    if (url) links.add(url);
  }
  function visit(node: Part) {
    if (node.type === "text") {
      const value = node.value ?? "";
      text.push(value);
      for (const match of value.matchAll(/https?:\/\/[^\s<>"，。]+/gi)) addSource(match[0]);
    }
    if (node.type === "link" || node.type === "image") {
      const url = node.url ?? "";
      if (isPicture(node, url)) images.add(url);
      else if (node.type === "link") addSource(url);
      return;
    }
    node.children?.forEach(visit);
  }
  visit(fromMarkdown(post.body));
  return {
    post,
    images: [...images],
    links: [...links],
    text: text.join(" ").trim().slice(0, 180),
    author: post.author?.name ?? post.author?.login ?? "—",
  };
}

const pageSize = 18;
export function ReferenceView({
  base,
  mode,
  title,
  comments,
  brief,
  submit,
}: {
  submit: (body: string, requestId: string) => Promise<void>;
  base: string;
  mode: "references" | "table";
  title: string;
  comments: ContributionItem[];
  brief: ReactNode;
}) {
  const table = mode === "table";
  const [adding, toggle] = useState(false);
  const [query, search] = useState("");
  const [limit, show] = useState(pageSize);
  const filtered = useMemo(() => {
    const term = query.toLowerCase().trim();
    return comments
      .filter((p) =>
        [p.author?.name, p.author?.login, p.body].join(" ").toLowerCase().includes(term),
      )
      .reverse();
  }, [query, comments]);
  const rows = useMemo(() => filtered.slice(0, limit).map(summary), [filtered, limit]);
  return (
    <section className="refs">
      <a className="back-link" href={base}>
        <ArrowLeft size={15} />
        {t("Full discussion")}
      </a>
      <div className="heading">
        <h1>{title}</h1>
        {!adding && (
          <button className="primary" type="button" onClick={() => toggle(true)}>
            {t("Add reference")}
          </button>
        )}
      </div>
      <details className="ref-brief">
        <summary>{t("Brief")}</summary>
        {brief}
      </details>
      {adding && <ReferenceForm post={submit} cancel={() => toggle(false)} />}
      <div className="ref-tools">
        <input
          type="search"
          aria-label={t("Search comments")}
          placeholder={t("Search comments")}
          value={query}
          onChange={(event) => {
            search(event.target.value);
            show(pageSize);
          }}
        />
        <div className="segmented">
          <a href={`${base}/references`} aria-current={table ? undefined : "page"}>
            <LayoutGrid size={15} />
            {t("Gallery")}
          </a>
          <a href={`${base}/table`} aria-current={table ? "page" : undefined}>
            <Table2 size={15} />
            {t("Table")}
          </a>
        </div>
      </div>
      <p className="meta" role="status">
        {t("Comments")} {filtered.length} · {t("Latest first")}
      </p>
      <div className={table ? "ref-list sheet" : "ref-grid"}>
        {table && (
          <div className="ref-titles">
            <span>{t("Comment")}</span>
            <span>{t("Contributor")}</span>
            <span>{t("Replies")}</span>
            <span>{t("Sources")}</span>
          </div>
        )}
        {rows.map(({ post, images, links, text, author }) => (
          <div className="ref-card" key={post.id}>
            <a className="ref-open" href={`${base}/${mode}:${post.id}`}>
              <span className="ref-copy">
                <span className="ref-art">
                  {images.slice(0, 2).map((url, i) => (
                    <img
                      key={url}
                      loading="lazy"
                      src={url}
                      alt={`${t("Reference view")} ${i + 1}`}
                    />
                  ))}
                  {!images.length &&
                    (links.length ? <Link2 size={25} /> : <MessageSquare size={25} />)}
                  {images.length > 2 && (
                    <small>
                      <Images size={14} />
                      {images.length}
                    </small>
                  )}
                </span>
                <strong>
                  {text || (links.length ? new URL(links[0]).hostname : t("Open comment"))}
                </strong>
              </span>
              <span className="ref-by">
                {author}
                <small>
                  {new Date(post.updatedAt).toLocaleDateString(document.documentElement.lang)}
                </small>
              </span>
              <small className="ref-count">
                {t("Replies")} {post.replies?.length ?? 0}
              </small>
            </a>
            <div className="ref-links">
              {links.map((url) => (
                <a key={url} href={url} target="_blank" rel="noreferrer" title={url}>
                  <Link2 size={13} />
                  {new URL(url).hostname}
                </a>
              ))}
            </div>
          </div>
        ))}
      </div>
      {limit < filtered.length && (
        <button type="button" onClick={() => show(limit + pageSize)}>
          {t("Show more")}
        </button>
      )}
    </section>
  );
}
