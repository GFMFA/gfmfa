import { Images, LayoutGrid, Link2, MessageSquare, Table2 } from "lucide-react";
import { fromMarkdown } from "mdast-util-from-markdown";
import { useMemo, useState } from "react";
import { attachmentResolver, githubUploads } from "./attachments.ts";
import { ReferenceForm } from "./reference-form.tsx";
import { t } from "./shared.tsx";
import type { ContributionItem } from "./threads.tsx";
import "./reference-view.css";

type Root = ReturnType<typeof fromMarkdown>;
type Part = Root | Root["children"][number];

function linkDefinitions(root: Root) {
  const definitions = new Map<string, string>();
  // Markdown resolves forward references and uses the first definition for each identifier.
  function collect(node: Part) {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
    if ("children" in node) node.children.forEach(collect);
  }
  collect(root);
  return definitions;
}

function sourceLink(url: string) {
  if (
    !/^https?:\/\//i.test(url) ||
    url.startsWith(githubUploads) ||
    url.startsWith(`${location.origin}/assets/`)
  )
    return;
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return parsed.href;
  } catch {
    // Ignore malformed source links in free-form comments.
  }
}

function summary(post: ContributionItem, path: string) {
  const root = fromMarkdown(post.body);
  const definitions = linkDefinitions(root);
  const attachment = attachmentResolver(path, post.id);
  const prefix = `${location.origin}/assets/`;
  const images = new Set<string>();
  const links = new Set<string>();
  const text: string[] = [];
  function addSource(input: string) {
    const url = sourceLink(input);
    if (url) links.add(url);
  }
  function addMedia(
    node: Extract<Part, { type: "link" | "linkReference" | "image" | "imageReference" }>,
  ) {
    const url = "url" in node ? node.url : definitions.get(node.identifier);
    if (!url) return;
    const proxy = attachment(url);
    const asset = url.startsWith(prefix) && /^[\w-]+$/.test(url.slice(prefix.length));
    if (!proxy && !asset) {
      if ("children" in node) addSource(url);
      return;
    }
    if ("children" in node) {
      const first = node.children[0];
      if (first?.type !== "text" || !/\.(png|jpe?g|webp|avif|gif)(?:\s|$)/i.test(first.value))
        return;
    }
    images.add(proxy ?? url);
  }
  function visit(node: Part, insideLink = false) {
    if (node.type === "text" && !insideLink) {
      const value = node.value;
      if (value.trim() !== "·") text.push(value);
      for (const match of value.matchAll(/https?:\/\/[^\s<>"，。]+/gi)) addSource(match[0]);
    }
    const link = node.type === "link" || node.type === "linkReference";
    if (link || node.type === "image" || node.type === "imageReference") addMedia(node);
    if ("children" in node) {
      for (const child of node.children) visit(child, insideLink || link);
    }
  }
  visit(root);
  return {
    post,
    images: [...images],
    links: [...links],
    text: text.join(" ").trim().slice(0, 180),
    author: post.author?.name ?? post.author?.login ?? "—",
  };
}

export function CommentViews({ base, mode }: { base: string; mode: string }) {
  return (
    <div className="segmented comment-views">
      <a href={base} aria-current={!mode ? "page" : undefined}>
        <MessageSquare size={15} />
        {t("Discussion")}
      </a>
      <a href={`${base}/references`} aria-current={mode === "references" ? "page" : undefined}>
        <LayoutGrid size={15} />
        {t("Gallery")}
      </a>
      <a href={`${base}/table`} aria-current={mode === "table" ? "page" : undefined}>
        <Table2 size={15} />
        {t("Table")}
      </a>
    </div>
  );
}

const pageSize = 18;
export function ReferenceView({
  base,
  mode,
  comments,
  submit,
}: {
  submit: (body: string, requestId: string) => Promise<void>;
  base: string;
  mode: "references" | "table";
  comments: ContributionItem[];
}) {
  const table = mode === "table";
  const path = base.replace(/^#/, "/");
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
  const rows = useMemo(
    () => filtered.slice(0, limit).map((post) => summary(post, path)),
    [filtered, limit, path],
  );
  return (
    <section className="refs">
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
        {!adding && (
          <button className="primary" type="button" onClick={() => toggle(true)}>
            {t("Add reference")}
          </button>
        )}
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
