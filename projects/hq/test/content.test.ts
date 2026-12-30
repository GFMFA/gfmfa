import assert from "node:assert/strict";
import { test } from "node:test";
import { body } from "../src/content.ts";
import { prose } from "./post-data.ts";

// #96, ADR 0011, ADR 0018. Only words owned by the Entry survive projection.
test("structured prose exports its own words without a citation or Member snapshot", () => {
  const text = (value: string) => ({
    kind: "text",
    text: value,
    marks: ["bold", "italic", "strike", "code"],
  });
  const target = crypto.randomUUID();
  const block = {
    type: "prose",
    schemaVersion: 1,
    id: crypto.randomUUID(),
    data: [
      { kind: "heading", level: 2, content: [text("纸样")] },
      {
        kind: "paragraph",
        content: [
          { kind: "mention", member: target },
          text("请见"),
          { kind: "citation", entry: target },
        ],
      },
      { kind: "quote", content: [text("柔和")] },
      { kind: "bullet", content: [text("正面")] },
      { kind: "ordered", content: [text("背面")] },
      { kind: "code", text: "L = 50" },
      { kind: "check", text: "打样", checked: true },
      {
        kind: "table",
        rows: [
          [[text("名称")], [text("数量")]],
          [[text("棉纸")], [text("2")]],
        ],
      },
    ],
  };
  const parsed = body([block]);
  assert.equal(parsed.plain, "纸样\n请见\n柔和\n正面\n背面\nL = 50\n打样\n名称\t数量\n棉纸\t2");
  assert.deepEqual(parsed.blocks, [block]);
  function web(url: string) {
    return body([
      {
        ...block,
        data: [{ kind: "paragraph", content: [{ kind: "web", id: target, url, label: "来源" }] }],
      },
    ]);
  }
  assert.equal(web("https://example.org/design").plain, "来源");
  for (const link of [
    "file:///home/photo",
    "https://name:password@example.org/",
    "data:text/html,test",
    "javascript:alert(1)",
  ]) {
    assert.throws(() => web(link));
  }
});

// ADR 0011: an older editor knows nothing about this future envelope.
test("unknown Blocks survive sibling edits and give a safe fallback", () => {
  const existing = {
    id: crypto.randomUUID(),
    type: "proof-sheet",
    schemaVersion: 3,
    data: { literal: "<img src=x>", v: [1, null] },
    handles: [crypto.randomUUID()],
  };
  const text = prose("修改后");
  const result = body([existing, text], [existing]);
  assert.deepEqual(result.blocks, [existing, text]);
  assert.doesNotMatch(result.plain, /img|proof-sheet/);
  assert.match(result.plain, /修改后/);
  assert.throws(() => body([{ ...existing, data: "覆盖扩展数据" }, text], [existing]));
  assert.throws(() => body([existing]));
});

// #107. An image names one specific web element, independent of its position in the Entry.
test("source pairs are explicit and disappear with the selected link", () => {
  const source = crypto.randomUUID();
  const attachment = {
    type: "attachment",
    schemaVersion: 1,
    id: crypto.randomUUID(),
    data: { handle: crypto.randomUUID(), caption: "门口", source },
  };
  const reference = {
    type: "reference",
    schemaVersion: 1,
    id: crypto.randomUUID(),
    data: { kind: "folder", target: crypto.randomUUID() },
  };
  const links = {
    ...prose(""),
    data: [
      {
        kind: "paragraph",
        content: [
          { kind: "web", label: "图源", url: "https://example.org/art", id: source },
          { kind: "web", label: "其他", url: "https://example.net/other", id: crypto.randomUUID() },
        ],
      },
    ],
  };
  const result = body([attachment, reference, links]);
  assert.deepEqual(result.blocks, [attachment, reference, links]);
  assert.equal(result.plain, "门口\n图源其他");
  assert.equal(body([reference]).summary, "网盘链接");
  assert.equal(body([{ ...attachment, data: { handle: attachment.data.handle } }]).summary, "附件");
  const edit = body(
    [
      attachment,
      { ...links, data: [{ kind: "paragraph", content: links.data[0].content.slice(1) }] },
    ],
    result.blocks,
  );
  assert.deepEqual(edit.blocks[0], {
    ...attachment,
    data: { handle: attachment.data.handle, caption: "门口" },
  });
  assert.throws(() => body([{ ...reference, data: { ...reference.data, name: "不应存储" } }]));
  assert.throws(() => body([attachment, { ...attachment, id: crypto.randomUUID() }]));
});
