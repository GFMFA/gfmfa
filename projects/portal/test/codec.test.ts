import assert from "node:assert/strict";
import { test } from "node:test";
import { attribute, strip } from "../src/codec.ts";
import {
  collectionBody,
  description,
  readReference,
  sourceLink,
  writeReference,
} from "../src/reference.ts";

const origin = "https://portal.example";
test("a reference survives GitHub attribution and keeps both assets and their sources", () => {
  const record = {
    title: "Winter layers",
    tags: "coat, wool",
    source: "https://example.org/look?set=1&color=blue",
    images: [
      { id: "a-1", source: "" },
      { id: "b-2", source: "https://example.org/collar" },
    ],
    note: "Compare the collars.\n\n---\n\nCheck cuffs.",
  };
  const body = writeReference(record, origin);
  assert.match(body, /\[Image\]\(https:\/\/portal\.example\/assets\/a-1\)/);
  assert.match(body, /\[Source\]\(https:\/\/example\.org\/collar\)/);
  const saved = attribute(compose(body, []).body, { id: "u", name: "A" }, []);
  assert.deepEqual(assets(saved, origin), ["a-1", "b-2"]);
  assert.deepEqual(readReference(strip(saved).body.replaceAll("\n", "\r\n"), origin), record);
});

test("unrecognized, unsafe and incomplete records remain ordinary comments", () => {
  const prefix = "<!-- portal:reference v1 -->\n\n";
  for (const line of [
    "### No source or image",
    "[Image](https://external.example/assets/a)",
    "[Source](javascript:alert%281%29)",
    "[Source](https://example.org/)\n\nNative addition",
    "[Image](https://portal.example/assets/a) · [Source](data:text/html,hi)",
  ])
    assert.equal(readReference(prefix + line, origin), null);
  assert.equal(readReference("[Source](https://example.org/)", origin), null);
});

test("collections opt in explicitly and accept a link without uploading an image", () => {
  const root = collectionBody("Collect ideas here");
  assert.equal(description(root), "Collect ideas here");
  assert.equal(description(`Example\n${root}`), null);
  assert.equal(description("Collect ideas here"), null);
  const source = sourceLink("https://example.org/look(1)");
  assert.equal(source, "https://example.org/look%281%29");
  const link = { title: "", tags: "", source, images: [], note: "" };
  assert.deepEqual(readReference(writeReference(link, origin), origin), link);
});

test("author and local assignments change independently", () => {
  const member = { id: "u", name: "A <B>" };
  assert.equal(attribute("body", null, []), "body");
  const local = attribute("body", null, [member]);
  assert.match(local, /Assigned to: A &lt;B&gt;/);
  assert.deepEqual(strip(local), { body: "body", meta: { assignees: ["u"] } });
  assert.deepEqual(strip(attribute(local, member, [])), { body: "body", meta: { author: "u" } });
  assert.equal(strip("<!-- portal:meta invalid -->").body, "<!-- portal:meta invalid -->");
});

import { assets, compose } from "../src/codec.ts";

test("only prose mentions ping accessible identities", () => {
  const code = "\n~~~js\n@[u]\n~~~\n`@[u]`";
  assert.deepEqual(
    compose(`@[u] @[v]${code}`, [
      { id: "u", name: "user", login: "native" },
      { id: "v", name: "local" },
    ]),
    { body: `@native ＠local${code}`, targets: ["u", "v"] },
  );
  assert.deepEqual(
    assets("https://portal.test/assets/a-b https://other.test/assets/c", "https://portal.test"),
    ["a-b"],
  );
});

import { renderForm, template } from "../src/forms.ts";

test("issue forms enforce required inputs, skip blanks and fail open to free text on invalid definitions", () => {
  for (const invalid of ["[", "body: []", "body: [null]"]) assert.equal(template(invalid), null);
  const form = template(
    "name: Plan\nbody:\n - type: textarea\n   attributes: {label: Goal}\n   validations: {required: true}\n - type: input\n   attributes: {label: Context}",
  );
  assert.ok(form);
  assert.throws(() => renderForm(form, [" ", "context"]));
  assert.equal(renderForm(form, [" build ", " "]), "### Goal\n\nbuild");
  assert.throws(() => renderForm({ ...form, fields: [] }, []));
});

import { nativeMentions } from "../src/codec.ts";

test("mentions respect Markdown code, links, quotes and email addresses", () => {
  const markdown =
    "@native, [email](https://example.test/@native) name@native.test `@native`\n> ~~~\n> @native @[u]\n> ~~~";
  expectMentions();
  function expectMentions() {
    const result = nativeMentions(markdown, [{ id: "u", login: "native", name: "Octo" }]);
    assert.equal(result.body, markdown.replace("@native,", "@Octo,"));
    assert.deepEqual(result.targets, ["u"]);
    assert.equal(compose(markdown, [{ id: "u", name: "Octo", login: "native" }]).body, markdown);
  }
});
test("multiline code spans and indented code never send mentions", () => {
  const code = "`code\n@[u]\ncode`\n\n    @[u]";
  assert.deepEqual(compose(code, [{ id: "u", name: "Example", login: "writer" }]), {
    body: code,
    targets: [],
  });
});
