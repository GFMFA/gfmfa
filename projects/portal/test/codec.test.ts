import assert from "node:assert/strict";
import { test } from "node:test";
import { attribute, strip } from "../src/codec.ts";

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
