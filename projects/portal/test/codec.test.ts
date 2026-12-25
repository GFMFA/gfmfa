import assert from "node:assert/strict";
import { test } from "node:test";
import { assets, compose, nativeMentions } from "../src/codec.ts";
import { parseTemplates, renderForm, template } from "../src/forms.ts";

test("compose serializes every prose mention to non-pinging text regardless of GitHub login", () => {
  const code = "\n~~~js\n@[u]\n~~~\n`@[u]`";
  assert.deepEqual(
    compose(`@[u] @[v]${code}`, [
      { id: "u", name: "Ada Lovelace", login: "native" },
      { id: "v", name: "Local" },
    ]),
    { body: `＠Ada Lovelace ＠Local${code}`, targets: ["u", "v"] },
  );
  assert.deepEqual(
    assets("https://portal.test/assets/a-b https://other.test/assets/c", "https://portal.test"),
    ["a-b"],
  );
});

test("mentions respect Markdown code, links, quotes and email addresses", () => {
  const markdown =
    "@native, [email](https://example.test/@native) name@native.test `@native`\n> ~~~\n> @native @[u]\n> ~~~";
  const result = nativeMentions(markdown, [{ id: "u", login: "native", name: "Octo" }]);
  assert.equal(result.body, markdown.replace("@native,", "@Octo,"));
  assert.deepEqual(result.targets, ["u"]);
  assert.equal(compose(markdown, [{ id: "u", name: "Octo", login: "native" }]).body, markdown);
});

test("multiline code spans and indented code never send mentions", () => {
  const code = "`code\n@[u]\ncode`\n\n    @[u]";
  assert.deepEqual(compose(code, [{ id: "u", name: "Example", login: "writer" }]), {
    body: code,
    targets: [],
  });
});

test("issue forms enforce required inputs, skip blanks and isolate per-file parse failures", () => {
  for (const invalid of ["[", "body: []", "body: [null]"]) assert.equal(template(invalid), null);
  const validBug =
    "name: Bug\ntype: Bug\nlabels: [bug]\nbody:\n - type: textarea\n   attributes: {label: Steps}\n   validations: {required: true}\n - type: input\n   attributes: {label: Context}";
  const form = template(validBug);
  assert.ok(form);
  assert.throws(() => renderForm(form, [" ", "context"]));
  assert.equal(renderForm(form, [" build ", " "]), "### Steps\n\nbuild");
  assert.throws(() => renderForm({ ...form, fields: [] }, []));

  const parsed = parseTemplates([
    { name: "config.yml", source: "blank_issues_enabled: false" },
    { name: "bug.yml", source: validBug },
    { name: "broken.yml", source: "name: Broken\nbody: [" },
    {
      name: "unsupported.yaml",
      source: "name: Unsupported\nbody:\n  - type: file\n    attributes: {label: Upload}",
    },
    {
      name: "markdown-only.yml",
      source: "name: Notice\nbody:\n  - type: markdown\n    attributes: {value: Read first}",
    },
  ]);
  assert.equal(parsed.forms.length, 1);
  assert.equal(parsed.forms[0].name, "Bug");
  assert.equal(parsed.blank, false);
  assert.deepEqual(
    parsed.diagnostics.map((d) => d.file),
    ["broken.yml", "unsupported.yaml", "markdown-only.yml"],
  );
  for (const d of parsed.diagnostics) {
    assert.ok(d.reason.length > 0);
    assert.doesNotMatch(d.reason, /Read first|Upload/);
  }
});

test("parseTemplates falls back to blank issues when all forms fail or config.yml is invalid", () => {
  const onlyBroken = parseTemplates([
    { name: "config.yml", source: "blank_issues_enabled: false" },
    { name: "bad.yml", source: "name: Bad\nbody: []" },
  ]);
  assert.equal(onlyBroken.forms.length, 0);
  assert.equal(onlyBroken.blank, true);
  assert.equal(onlyBroken.diagnostics.length, 1);

  const badConfig = parseTemplates([
    { name: "config.yaml", source: ": invalid: [" },
    {
      name: "task.yml",
      source: "name: Task\nbody:\n  - type: input\n    attributes: {label: Goal}",
    },
  ]);
  assert.equal(badConfig.forms.length, 1);
  assert.equal(badConfig.blank, true);
  assert.deepEqual(
    badConfig.diagnostics.map((d) => d.file),
    ["config.yaml"],
  );
});
