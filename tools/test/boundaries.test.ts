import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { checkBoundaries } from "../lib/boundaries.ts";

describe("boundaries", () => {
  it("allows intra-project relative imports, declared package imports, and comments", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-bounds-ok-"));
    try {
      mkdirSync(join(dir, "projects", "site", "src"), { recursive: true });
      mkdirSync(join(dir, "tools", "lib"), { recursive: true });
      writeFileSync(
        join(dir, "projects", "site", "src", "index.ts"),
        [
          '// import "../other/secret.ts"',
          'import { util } from "./util.ts";',
          'import { shared } from "@gfmfa/shared";',
          "export const v = [util, shared];",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        join(dir, "tools", "lib", "a.ts"),
        'import { b } from "./b.ts";\nexport const x = b;\n',
        "utf8",
      );

      assert.doesNotThrow(() =>
        checkBoundaries(dir, [
          { relPath: "projects/site/src/index.ts", isBinary: false },
          { relPath: "tools/lib/a.ts", isBinary: false },
        ]),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects relative imports escaping projects/<name>/ or tools/", () => {
    const dir = mkdtempSync(join(tmpdir(), "gfmfa-bounds-bad-"));
    try {
      mkdirSync(join(dir, "projects", "alpha", "src"), { recursive: true });
      mkdirSync(join(dir, "tools", "lib"), { recursive: true });
      writeFileSync(
        join(dir, "projects", "alpha", "src", "leak.ts"),
        'import { secret } from "../../beta/src/secret.ts";\nexport const s = secret;\n',
        "utf8",
      );
      writeFileSync(
        join(dir, "projects", "alpha", "src", "tools-leak.ts"),
        'const t = await import("../../../tools/lib/git.ts");\nexport { t };\n',
        "utf8",
      );
      writeFileSync(
        join(dir, "tools", "lib", "project-leak.ts"),
        'import { app } from "../../projects/alpha/src/index.ts";\nexport { app };\n',
        "utf8",
      );
      writeFileSync(
        join(dir, "projects", "alpha", "src", "regex-and-template.js"),
        [
          'const re = /["]/;',
          'import "../../beta/src/secret.js";',
          `const s = \`\${require("../../beta/src/other.js")}\`;`,
          'const n = 1 / require("../../beta/src/div.js");',
          'if (re) /["]/.test(s);',
          'import "../../beta/src/after-if.js";',
          "export { re, s, n };",
        ].join("\n"),
        "utf8",
      );

      assert.throws(
        () => checkBoundaries(dir, [{ relPath: "projects/alpha/src/leak.ts", isBinary: false }]),
        /escapes projects\/alpha/,
      );
      assert.throws(
        () =>
          checkBoundaries(dir, [{ relPath: "projects/alpha/src/tools-leak.ts", isBinary: false }]),
        /escapes projects\/alpha/,
      );
      assert.throws(
        () => checkBoundaries(dir, [{ relPath: "tools/lib/project-leak.ts", isBinary: false }]),
        /escapes tools\//,
      );
      assert.throws(
        () =>
          checkBoundaries(dir, [
            { relPath: "projects/alpha/src/regex-and-template.js", isBinary: false },
          ]),
        /secret\.js" escapes projects\/alpha[\s\S]*other\.js" escapes projects\/alpha[\s\S]*div\.js" escapes projects\/alpha[\s\S]*after-if\.js" escapes projects\/alpha/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
