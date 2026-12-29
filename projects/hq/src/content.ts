import { z } from "zod";
import { requireThat } from "./database.ts";

const text = z.strictObject({
  kind: z.literal("text"),
  text: z.string(),
  marks: z.array(z.enum(["bold", "italic", "strike", "code"])).optional(),
});
const link = z.strictObject({
  kind: z.literal("web"),
  id: z.uuid(),
  label: z.string(),
  url: z
    .string()
    .max(4096)
    .refine((href) => {
      const url = URL.parse(href);
      return !!url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
    }),
});
const inline = z.discriminatedUnion("kind", [
  text,
  link,
  z.strictObject({ kind: z.literal("mention"), member: z.uuid() }),
  z.strictObject({ kind: z.literal("citation"), entry: z.uuid() }),
]);
const line = z.array(inline);
const proseLine = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["paragraph", "quote", "bullet", "ordered"]), content: line }),
  z.strictObject({ kind: z.literal("heading"), level: z.int().min(1).max(6), content: line }),
  z.strictObject({ kind: z.literal("code"), text: z.string() }),
  z.strictObject({ kind: z.literal("check"), text: z.string(), checked: z.boolean() }),
  z.strictObject({
    kind: z.literal("table"),
    align: z.array(z.enum(["center", "left", "right"]).nullable()).optional(),
    rows: z.array(z.array(line).min(1)).min(1),
  }),
]);
const prose = z.strictObject({
  id: z.uuid(),
  type: z.literal("prose"),
  schemaVersion: z.literal(1),
  data: z.array(proseLine),
});
const attachment = z.strictObject({
  id: z.uuid(),
  type: z.literal("attachment"),
  schemaVersion: z.literal(1),
  data: z.strictObject({
    handle: z.uuid(),
    caption: z.string().max(1000).optional(),
    source: z.uuid().optional(),
  }),
});
const reference = z.strictObject({
  id: z.uuid(),
  type: z.literal("reference"),
  schemaVersion: z.literal(1),
  data: z.strictObject({
    kind: z.enum(["file", "folder"]),
    target: z.uuid(),
  }),
});
const schema = z.discriminatedUnion("type", [prose, attachment, reference]);
export type Prose = z.output<typeof prose>;
export type Attachment = z.output<typeof attachment>;
export type Reference = z.output<typeof reference>;
export function isAttachment(block: Block): block is Attachment {
  return block.type === "attachment" && block.schemaVersion === 1;
}
export function isReference(block: Block): block is Reference {
  return block.type === "reference" && block.schemaVersion === 1;
}
function known(block: Block) {
  return isProse(block) || isAttachment(block) || isReference(block);
}
export type Block =
  | Prose
  | Attachment
  | Reference
  | { id: string; type: string; schemaVersion: number; data: unknown; handles?: string[] };
export function isProse(block: Block): block is Prose {
  return block.type === "prose" && block.schemaVersion === 1;
}
export type ProseLine = z.output<typeof proseLine>;
export type Inline = z.output<typeof inline>;

function words(content: Inline[]) {
  return content
    .map((item) => {
      if (item.kind === "web") return item.label || item.url;
      return item.kind === "text" ? item.text : "";
    })
    .join("");
}

function plainLine(row: ProseLine) {
  if ("text" in row) return row.text;
  if (row.kind === "table") return row.rows.map((cells) => cells.map(words).join("\t")).join("\n");
  return words(row.content);
}

export function elements(blocks: Block[]): Inline[] {
  return blocks.filter(isProse).flatMap((block) =>
    block.data.flatMap((row) => {
      if ("content" in row) return row.content;
      if (row.kind === "table") return row.rows.flat(2);
      return [];
    }),
  );
}

function preserve(input: unknown, existing: Block[]) {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const previous = existing.find(
    (block) => !known(block) && JSON.stringify(block) === JSON.stringify(input),
  );
  requireThat(previous, "无法修改此内容，请保留原样。", 400);
  return previous;
}

export function body(input: unknown, existing: Block[] = []) {
  requireThat(Array.isArray(input), "请先填写内容。", 400);
  const blocks = input.map((item) => preserve(item, existing));
  requireThat(
    existing.every((block) => known(block) || blocks.includes(block)),
    "请保留尚不支持的内容。",
    400,
  );
  requireThat(
    new Set(blocks.map((block) => block.id)).size === blocks.length,
    "内容重复，请检查后重试。",
    400,
  );
  const links = elements(blocks).flatMap((item) => (item.kind === "web" ? [item.id] : []));
  requireThat(links.length === new Set(links).size, "来源链接重复，请重新插入。", 400);
  const handles = new Set<string>();
  const plain = blocks
    .flatMap((block) => {
      if (isProse(block)) return block.data.map(plainLine);
      if (isReference(block)) return [];
      if (!isAttachment(block)) return ["此内容暂不支持"];
      const { source, handle, caption } = block.data;
      requireThat(!handles.has(handle), "附件重复，请检查后重试。", 400);
      handles.add(handle);
      if (source && !links.includes(source)) delete block.data.source;
      return caption ? [caption] : [];
    })
    .join("\n")
    .trim();
  const fallback = handles.size ? "附件" : blocks.some(isReference) ? "网盘链接" : "";
  requireThat(
    plain || fallback || elements(blocks).some((item) => item.kind !== "text"),
    "请先填写内容。",
    400,
  );
  return { blocks, plain, summary: plain.split("\n")[0].slice(0, 160) || fallback };
}
// Index only the dynamic first line. Names and citation numbers are resolved
// with the reader's current authority, never copied into the Entry.
export type Lead = (string | Extract<Inline, { kind: "citation" | "mention" }>)[];
function leadParts(content: Inline[]) {
  const parts: Lead = [];
  let remaining = 160;
  for (const item of content) {
    if (item.kind === "citation" || item.kind === "mention") {
      parts.push(item);
      remaining--;
    } else {
      const value = item.kind === "web" ? item.label || item.url : item.text;
      const text = value.split("\n", 1)[0].slice(0, remaining);
      parts.push(text);
      remaining -= text.length;
      if (text.length < value.length) break;
    }
    if (!remaining) break;
  }
  return parts;
}

export function firstLine(blocks: Block[]): Lead | undefined {
  for (const block of blocks) {
    if (isAttachment(block) && block.data.caption?.trim()) return;
    if (!isProse(block)) continue;
    for (const line of block.data) {
      if (!("content" in line)) {
        if (plainLine(line).trim()) return;
        continue;
      }
      const parts = leadParts(line.content);
      if (parts.some((part) => typeof part !== "string")) return parts;
      if (plainLine(line).trim()) return;
    }
  }
}
