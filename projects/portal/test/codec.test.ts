import assert from "node:assert/strict";
import { test } from "node:test";
import { assets, compose, nativeMentions } from "../src/codec.ts";
import { parseTemplates, renderForm } from "../src/forms.ts";

test("compose serializes both structured and native prose mentions to non-pinging text", () => {
  const code = "\n~~~js\n@[u] @native\n~~~\n`@[u]` `@native`";
  assert.deepEqual(
    compose(`@[u] @[v] @native${code}`, [
      { id: "u", name: "Ada Lovelace", login: "native" },
      { id: "v", name: "Local" },
    ]),
    { body: `＠Ada Lovelace ＠Local ＠Ada Lovelace${code}`, targets: ["u", "v"] },
  );
  assert.deepEqual(
    assets("https://portal.test/assets/a-b https://other.test/assets/c", "https://portal.test"),
    ["a-b"],
  );
});

test("mentions respect Markdown code, links, quotes, punctuation, and email addresses", () => {
  const markdown =
    "@native, （@native） 请@native看一下 @native- @native_2 [email](https://example.test/@native) name@native.test foo.bar@native.test `@native`\n> ~~~\n> @native @[u]\n> ~~~";
  const result = nativeMentions(markdown, [{ id: "u", login: "native", name: "Octo" }]);
  assert.equal(
    result.body,
    "@Octo, （@Octo） 请@Octo看一下 @native- @native_2 [email](https://example.test/@native) name@native.test foo.bar@native.test `@native`\n> ~~~\n> @native @[u]\n> ~~~",
  );
  assert.deepEqual(result.targets, ["u"]);
  assert.equal(
    compose(markdown, [{ id: "u", name: "Octo", login: "native" }]).body,
    "＠Octo, （＠Octo） 请＠Octo看一下 @native- @native_2 [email](https://example.test/@native) name@native.test foo.bar@native.test `@native`\n> ~~~\n> @native @[u]\n> ~~~",
  );
});

test("multiline code spans and indented code never send mentions", () => {
  const code = "`code\n@[u]\ncode`\n\n    @[u]\n    @writer";
  assert.deepEqual(compose(code, [{ id: "u", name: "Example", login: "writer" }]), {
    body: code,
    targets: [],
  });
});

test("issue forms preserve textarea indentation, enforce required inputs, and isolate per-file parse failures", () => {
  const validBug =
    "name: Bug\ntype: Bug\nlabels: [bug]\nbody:\n - type: textarea\n   attributes: {label: Steps}\n   validations: {required: true}\n - type: input\n   attributes: {label: Context}";
  const parsed = parseTemplates([
    { name: "config.yml", source: "blank_issues_enabled: false" },
    { name: "bug.yml", source: validBug },
    { name: "broken.yml", source: "name: Broken\nbody: [" },
    {
      name: "alias.yml",
      source:
        "defaults: &d\n  label: Details\nname: Alias\nbody:\n  - type: input\n    attributes: *d",
    },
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
  assert.equal(parsed.forms[0].file, "bug.yml");
  assert.equal(parsed.forms[0].name, "Bug");
  assert.equal(parsed.blank, false);
  assert.deepEqual(
    parsed.diagnostics.map((d) => d.file),
    ["broken.yml", "alias.yml", "unsupported.yaml", "markdown-only.yml"],
  );
  assert.equal(
    parsed.diagnostics.find((d) => d.file === "alias.yml")?.reason,
    "YAML aliases are not supported",
  );
  for (const d of parsed.diagnostics) {
    assert.ok(d.reason.length > 0);
    assert.doesNotMatch(d.reason, /Read first|Upload/);
  }

  const form = parsed.forms[0];
  assert.throws(() => renderForm(form, [" ", "context"]));
  assert.equal(renderForm(form, ["    indented()\n", " "]), "### Steps\n\n    indented()\n");
  assert.throws(() => renderForm({ ...form, fields: [] }, []));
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
