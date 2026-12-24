import { type ReactNode, useEffect, useState } from "react";
import { type Reference, readReference, sourceLink, writeReference } from "../src/reference.ts";
import { upload } from "./files.tsx";
import { Field, Form, t } from "./shared.tsx";
import type { Post } from "./threads.tsx";
import "./references.css";

type Picture = { key: string; file?: File; id?: string; source: string };
const formats = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];

function Thumbnail({ picture }: { picture: Picture }) {
  const [url, set] = useState<string>();
  useEffect(() => {
    if (!picture.file) return;
    const preview = URL.createObjectURL(picture.file);
    set(preview);
    return () => URL.revokeObjectURL(preview);
  }, [picture.file]);
  return (
    <img
      className="ref-thumb"
      src={picture.file ? url : `/assets/${picture.id}`}
      alt={picture.file?.name ?? ""}
    />
  );
}

export function ReferenceForm({
  initial,
  save,
  cancel,
}: {
  initial?: Reference;
  save: (body: string, requestId: string) => Promise<void>;
  cancel: () => void;
}) {
  const [pictures, set] = useState<Picture[]>(
    () => initial?.images.map((image) => ({ ...image, key: crypto.randomUUID() })) ?? [],
  );
  const [uploaded] = useState(() => new Map<string, string>());
  const [progress, show] = useState("");
  const [invalid, reject] = useState(false);
  return (
    <Form
      label="Reference"
      submit={async (data, requestId) => {
        const text = (key: string) => String(data.get(key) ?? "").trim();
        const link = (key: string) => {
          const url = text(key);
          if (!url) return "";
          const result = sourceLink(url);
          if (!result) throw Error(t("Use an HTTP or HTTPS link without credentials"));
          return result;
        };
        const source = link("source");
        if (!source && !pictures.length) throw Error(t("Add images or a source URL"));
        const links = pictures.map((p) => link(p.key));
        const images: Reference["images"] = [];
        try {
          for (const [index, picture] of pictures.entries()) {
            let id = picture.id ?? uploaded.get(picture.key);
            if (!id && picture.file) {
              const update = (n: number) => show(`${index + 1}/${pictures.length} · ${n}%`);
              update(0);
              id = await upload(picture.file, null, update);
              // Keep completed uploads across a later file failure or a lost comment response.
              uploaded.set(picture.key, id);
            }
            if (!id) throw Error(t("Upload stalled. Try again"));
            images.push({ id, source: links[index] });
          }
          show("");
          await save(
            writeReference(
              {
                title: text("title"),
                note: text("note"),
                tags: text("tags"),
                source,
                images,
              },
              location.origin,
            ),
            requestId,
          );
        } finally {
          show("");
        }
      }}
    >
      <Field label="Title" name="title" value={initial?.title} />
      <label>
        {t("Source URL")}
        <input name="source" type="url" placeholder="https://" defaultValue={initial?.source} />
      </label>
      <small>{t("The source applies to all images unless overridden")}</small>
      <label className="upload">
        {t("Images")}
        <input
          type="file"
          multiple
          accept={formats.join(",")}
          name="images"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            const valid = files.filter((file) => file.size && formats.includes(file.type));
            reject(valid.length !== files.length);
            set([
              ...pictures,
              ...valid.map((file) => ({ file, source: "", key: crypto.randomUUID() })),
            ]);
          }}
        />
      </label>
      {invalid && <small role="alert">{t("Choose JPEG, PNG, GIF, WebP or AVIF images")}</small>}
      {pictures.map((picture, index) => (
        <div className="ref-picture" key={picture.key}>
          <Thumbnail picture={picture} />
          <label>
            {t("Image source URL")} {index + 1}
            <input
              type="url"
              name={picture.key}
              defaultValue={picture.source}
              placeholder="https://"
            />
          </label>
          <button
            type="button"
            name="remove"
            aria-label={`${t("Remove image")} ${index + 1}`}
            onClick={(event) => {
              event.currentTarget.dispatchEvent(new Event("input", { bubbles: true }));
              set(pictures.filter((p) => p !== picture));
            }}
          >
            ×
          </button>
        </div>
      ))}
      <label>
        {t("Note")}
        <textarea name="note" defaultValue={initial?.note} />
      </label>
      <Field label="Tags" name="tags" value={initial?.tags} />
      <div className="row">
        <button type="submit" className="primary">
          {t("Save")}
        </button>
        <button type="button" onClick={cancel}>
          {t("Cancel")}
        </button>
        <small aria-live="polite">{progress}</small>
      </div>
    </Form>
  );
}

export function Collection({
  comments,
  number,
  render,
  add,
}: {
  comments: Post[];
  number: number;
  render: (post: Post) => ReactNode;
  add: (body: string, requestId: string) => Promise<void>;
}) {
  const [adding, toggle] = useState(false);
  const [gallery, view] = useState(() => matchMedia("(max-width: 699px)").matches);
  const [query, search] = useState("");
  const other: Post[] = [];
  const records = comments.flatMap((post) => {
    const record = readReference(post.body, location.origin);
    if (!record) {
      other.push(post);
      return [];
    }
    const member = post.author?.name ?? post.author?.login ?? "—";
    const sources = [
      ...new Set([record.source, ...record.images.map((i) => i.source)].filter(Boolean)),
    ];
    const text = [member, record.title, record.note, record.tags, ...sources].join(" ");
    return text.toLowerCase().includes(query.trim().toLowerCase())
      ? [{ post, record, member, sources }]
      : [];
  });
  return (
    <>
      <section aria-label={t("Reference collection")}>
        <div className="row">
          <h2 className="grow">
            {t("Reference collection")} · {records.length}
          </h2>
          {!adding && (
            <button className="primary" type="button" onClick={() => toggle(true)}>
              {t("Add reference")}
            </button>
          )}
        </div>
        {adding && <ReferenceForm save={add} cancel={() => toggle(false)} />}
        {comments.length > other.length && (
          <div className="row">
            <input
              className="ref-search"
              type="search"
              value={query}
              aria-label={t("Search references")}
              placeholder={t("Search references")}
              onChange={(event) => search(event.target.value)}
            />
            <button type="button" aria-pressed={gallery} onClick={() => view(true)}>
              {t("Gallery")}
            </button>
            <button type="button" aria-pressed={!gallery} onClick={() => view(false)}>
              {t("Table")}
            </button>
          </div>
        )}
        {records.length === 0 && (
          <small>{query ? t("No matching threads") : t("Add images or a source URL")}</small>
        )}
        <div className={gallery ? "ref-grid" : "ref-table"}>
          {!gallery && records.length > 0 && (
            <div className="ref-entry ref-head">
              <div>
                <span>{t("Images")}</span>
                <span>{t("Reference")}</span>
                <span>{t("Contributor")}</span>
                <span>{t("Replies")}</span>
              </div>
              <span>{t("Source URL")}</span>
            </div>
          )}
          {records.map(({ post, record, member, sources }) => (
            <div className="ref-entry" key={post.id}>
              <a href={`#discussions/${number}/${post.id}`}>
                <span className="ref-images">
                  {record.images.slice(0, 2).map(({ id }, index) => (
                    <img
                      key={id}
                      loading="lazy"
                      src={`/assets/${id}`}
                      alt={`${t("Images")} ${index + 1}`}
                    />
                  ))}
                  {record.images.length > 2 && <small>+{record.images.length - 2}</small>}
                </span>
                <span>
                  <strong>
                    {record.title || (sources[0] ? new URL(sources[0]).hostname : t("Reference"))}
                  </strong>
                  <small className="ref-note">{record.note}</small>
                  {record.tags && <span className="tag">{record.tags}</span>}
                </span>
                <small>
                  {member}
                  <br />
                  {new Date(post.updatedAt).toLocaleDateString(document.documentElement.lang)}
                </small>
                <small>
                  {t("Replies")} {post.replies?.length ?? 0}
                </small>
              </a>
              <div>
                {sources.map((url) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer" title={url}>
                    {new URL(url).hostname}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
      {other.length > 0 && <h2>{t("Other comments")}</h2>}
      {other.map(render)}
    </>
  );
}
