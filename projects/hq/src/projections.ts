import type { Attachment, Block, Prose, Reference } from "./content.ts";
import type { Asset } from "./handles.ts";

export function attachment(block: Block): block is Attachment {
  return block.type === "attachment" && block.schemaVersion === 1;
}
export function reference(block: Block): block is Reference {
  return block.type === "reference" && block.schemaVersion === 1;
}
export function prose(block: Block): block is Prose {
  return block.type === "prose" && block.schemaVersion === 1;
}

type Run = { kind: "links" | "images" | "files" | "single"; blocks: Block[] };

export function pack(blocks: Block[], assets: Record<string, Asset>) {
  const runs: Run[] = [];
  for (const block of blocks) {
    const kind = reference(block)
      ? "links"
      : attachment(block)
        ? assets[block.data.handle]?.mime.startsWith("image/")
          ? "images"
          : "files"
        : "single";
    const last = runs.at(-1);
    if (last && kind !== "single" && last.kind === kind) last.blocks.push(block);
    else runs.push({ kind, blocks: [block] });
  }
  return runs;
}

export type Photo = Asset & { key: string; sourceId?: string; source?: URL; caption?: string };
type LiveFile = { id: string; name: string; handle?: string; bytes?: number; mime?: string };
export function sources(blocks: Block[]) {
  const urls = new Map<string, URL>();
  for (const block of blocks.filter(prose)) {
    for (const row of block.data) {
      const items = "content" in row ? row.content : row.kind === "table" ? row.rows.flat(2) : [];
      for (const item of items) if (item.kind === "web") urls.set(item.id, new URL(item.url));
    }
  }
  return urls;
}
export function pictures(
  blocks: Block[],
  assets: Record<string, Asset>,
  links: Record<string, LiveFile>,
): Photo[] {
  const urls = sources(blocks);
  const visible: Photo[] = [];
  for (const block of blocks) {
    const key = block.id;
    if (attachment(block)) {
      const { handle, caption, source } = block.data;
      const asset = assets[handle];
      if (asset?.mime.startsWith("image/"))
        visible.push({
          ...asset,
          key,
          caption,
          sourceId: source,
          source: source ? urls.get(source) : undefined,
        });
    } else if (reference(block)) {
      const item = links[block.data.target];
      if (item?.handle && item.mime?.startsWith("image/")) {
        visible.push({
          key,
          id: item.handle,
          name: item.name,
          mime: item.mime,
          bytes: item.bytes ?? 0,
        });
      }
    }
  }
  return visible;
}
// A capture can store a paragraph made entirely of explicit photo sources.
// Preserve independently authored labels, mixed paragraphs and unpaired links.
export function sourceParagraphs(blocks: Block[], assets: Record<string, Asset>) {
  const paired = new Set(
    blocks
      .filter(attachment)
      .filter((part) => assets[part.data.handle]?.mime.startsWith("image/"))
      .map((part) => part.data.source),
  );
  return blocks.filter(prose).filter((block) => {
    const line = block.data[0];
    if (block.data.length !== 1 || line?.kind !== "paragraph") return false;
    return (
      line.content.some((item) => item.kind === "web") &&
      line.content.every((item) =>
        item.kind === "text"
          ? !item.text.trim()
          : item.kind === "web" && paired.has(item.id) && item.label === new URL(item.url).host,
      )
    );
  });
}
