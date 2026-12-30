import assert from "node:assert/strict";
import { test } from "node:test";
import { pack, pictures } from "../src/projections.ts";
import { discussion } from "../src/reading.ts";

// ADR 0018. Reply 7 traces back to 2 through 4. Neither 3 nor 6 has a live descendant.
test("grouped discussion keeps just one placeholder for a missing root", () => {
  const rows = [
    { id: "opening", seq: 1 },
    { id: "a", seq: 2, replyTo: "opening", unavailable: true },
    { id: "b", seq: 3, unavailable: true },
    { id: "c", seq: 4, replyTo: "a", unavailable: true },
    { id: "d", seq: 5 },
    { id: "e", seq: 6, replyTo: "b", unavailable: true },
    { id: "f", seq: 7, replyTo: "c" },
    { id: "g", seq: 8, replyTo: "d" },
    { id: "h", seq: 9, replyTo: "a" },
  ];
  assert.deepEqual(
    discussion(rows, "grouped").map((r) => [r.seq, r.group, !!r.unavailable]),
    [
      [2, 2, true],
      [7, 2, false],
      [9, 2, false],
      [5, 5, false],
      [8, 5, false],
    ],
  );
  assert.deepEqual(
    discussion(rows, "oldest").map((r) => r.seq),
    [5, 7, 8, 9],
  );
  assert.deepEqual(
    discussion(rows, "newest").map((r) => r.seq),
    [9, 8, 7, 5],
  );
});

// #102. The same layout rule applies to an opening, a reply or a historical edition.
test("packing preserves runs of neighboring images, documents and references", () => {
  const photo = (id: string) => ({
    id,
    type: "attachment" as const,
    schemaVersion: 1 as const,
    data: { handle: id },
  });
  const reference = (id: string) => ({
    id,
    type: "reference",
    schemaVersion: 1,
    data: { kind: "file", target: id },
  });
  const text = (id: string) => ({ id, type: "prose", schemaVersion: 1, data: [] });
  const media = (id: string, mime: string) => ({ id, name: id, bytes: 1, mime });
  const assets = {
    a: media("a", "image/jpeg"),
    b: media("b", "image/png"),
    c: media("c", "image/webp"),
    d: media("d", "application/pdf"),
    e: media("e", "application/octet-stream"),
  };
  const layout = pack(
    [
      photo("a"),
      photo("b"),
      text("t"),
      photo("c"),
      reference("r"),
      reference("s"),
      photo("d"),
      photo("e"),
    ],
    assets,
  );
  assert.deepEqual(
    layout.map((run) => [run.kind, run.blocks.map((b) => b.id)]),
    [
      ["images", ["a", "b"]],
      ["single", ["t"]],
      ["images", ["c"]],
      ["links", ["r", "s"]],
      ["files", ["d", "e"]],
    ],
  );
});

// #102. Only the specifically paired web link is the source. Keep stored order, including repeated references.
test("photos inherit only their own captions and explicitly paired hosts", () => {
  const assets = { h: { id: "h", name: "照片", mime: "image/webp", bytes: 18 } };
  const item = { id: "item", name: "参考", handle: "ref", mime: "image/jpeg", bytes: 30 };
  const refs = (id: string) => ({
    type: "reference",
    id,
    schemaVersion: 1,
    data: { kind: "file", target: id },
  });
  const web = (id: string, url: string) => ({ kind: "web", id, url, label: "来源" });
  const blocks = [
    refs("item"),
    refs("hidden"),
    {
      type: "attachment",
      schemaVersion: 1,
      id: "b",
      data: { handle: "h", caption: "顶光", source: "pair" },
    },
    {
      type: "prose",
      id: "p",
      schemaVersion: 1,
      data: [
        {
          kind: "paragraph",
          content: [web("other", "https://other.test"), web("pair", "https://photo.test/albums/8")],
        },
      ],
    },
  ];
  const result = pictures(blocks, assets, { item });
  assert.deepEqual(
    result.map((p) => [p.id, p.name, p.caption, p.source?.host]),
    [
      ["ref", "参考", undefined, undefined],
      ["h", "照片", "顶光", "photo.test"],
    ],
  );
});
