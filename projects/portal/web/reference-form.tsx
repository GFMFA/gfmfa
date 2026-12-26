import { Images, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { assetLink, uploadAsset } from "./media.tsx";
import { Form, t } from "./shared.tsx";

const formats = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];

function Preview({ file }: { file: File }) {
  const [url, set] = useState<string>();
  useEffect(() => {
    const result = URL.createObjectURL(file);
    set(result);
    return () => URL.revokeObjectURL(result);
  }, [file]);
  return <img src={url} alt={file.name} />;
}

function source(data: FormData, key: string) {
  const input = String(data.get(key) ?? "").trim();
  if (!input) return "";
  const error = t("Use an HTTP or HTTPS link without credentials");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw Error(error);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw Error(error);
  const safe = url.href.replaceAll("(", "%28").replaceAll(")", "%29");
  return `[${url.hostname}](${safe})`;
}

export function ReferenceForm({
  post,
  cancel,
}: {
  post: (body: string, requestId: string) => Promise<void>;
  cancel: () => void;
}) {
  const [photos, set] = useState<{ key: string; file: File }[]>([]);
  const [progress, report] = useState("");
  const [invalid, reject] = useState(false);
  const uploaded = useRef(new Map<string, string>());
  return (
    <div className="inline-panel ref-form">
      <Form
        submit={async (data, requestId) => {
          const shared = source(data, "source");
          if (!shared && !photos.length) throw Error(t("Choose images or add a source link"));
          const overrides = photos.map((p) => source(data, p.key));
          const lines = [String(data.get("note") ?? "").trim(), shared];
          try {
            for (const [index, photo] of photos.entries()) {
              let id = uploaded.current.get(photo.key);
              if (!id) {
                const update = (n: number) => report(`${index + 1}/${photos.length} · ${n}%`);
                update(0);
                id = await uploadAsset(photo.file, update);
                // Reuse completed uploads if the next file fails or GitHub's response is lost.
                uploaded.current.set(photo.key, id);
              }
              lines.push([assetLink(id, photo.file), overrides[index]].filter(Boolean).join(" · "));
            }
            report("");
            await post(lines.filter(Boolean).join("\n\n"), requestId);
          } finally {
            report("");
          }
        }}
      >
        <label className="upload">
          <Images size={16} />
          {t("Choose images")}
          <input
            type="file"
            name="photos"
            multiple
            accept={formats.join(",")}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              const valid = files.filter((file) => file.size > 0 && formats.includes(file.type));
              reject(valid.length !== files.length);
              set([...photos, ...valid.map((file) => ({ file, key: crypto.randomUUID() }))]);
            }}
          />
        </label>
        {invalid && <small role="alert">{t("Choose JPEG, PNG, WebP, GIF or AVIF images")}</small>}
        <label>
          {t("Shared source")}
          <input name="source" type="url" placeholder="https://" />
        </label>
        <small>
          {t("Use one source for the group or add a different link beside each image.")}
        </small>
        {photos.map(({ file, key }, i) => (
          <div key={key} className="ref-photo">
            <Preview file={file} />
            <label>
              {t("Image source")} {i + 1}
              <input type="url" name={key} placeholder="https://" />
            </label>
            <button
              type="button"
              name="remove"
              aria-label={`${t("Remove image")} ${i + 1}`}
              onClick={(event) => {
                event.currentTarget.dispatchEvent(new Event("input", { bubbles: true }));
                set(photos.filter((p) => p.key !== key));
              }}
            >
              <X size={16} />
            </button>
          </div>
        ))}
        <label>
          {t("What should we borrow?")}
          <textarea name="note" />
        </label>
        <div className="row">
          <button className="primary" type="submit">
            {t("Post reference")}
          </button>
          <button type="button" onClick={cancel}>
            {t("Cancel")}
          </button>
          <small aria-live="polite">{progress}</small>
        </div>
      </Form>
    </div>
  );
}
