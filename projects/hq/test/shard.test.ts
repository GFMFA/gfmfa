import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { bootstrap, site, snapshot } from "./site.ts";
import { discoverUiTestEntries, selectShardFiles } from "./ui/shard.ts";

describe("UI test shard partitioning", () => {
  it("partitions every file once with deterministic tie-breaking and balanced weights", () => {
    const entries = [
      { file: "a.test.ts", bytes: 300 },
      { file: "b.test.ts", bytes: 300 },
      { file: "c.test.ts", bytes: 200 },
      { file: "d.test.ts", bytes: 150 },
      { file: "e.test.ts", bytes: 100 },
    ];
    const reversed = [...entries].reverse();
    const s1 = selectShardFiles(entries, 1, 2);
    const s2 = selectShardFiles(entries, 2, 2);
    assert.deepEqual(s1, selectShardFiles(reversed, 1, 2));
    assert.deepEqual(s2, selectShardFiles(reversed, 2, 2));
    assert.equal(s1[0], "a.test.ts");
    assert.equal(s2[0], "b.test.ts");
    const combined = [...s1, ...s2].sort();
    assert.deepEqual(
      combined,
      entries.map((e) => e.file),
    );
    assert.equal(new Set(combined).size, entries.length);

    const weight = (files: string[]) =>
      files.reduce((sum, f) => sum + (entries.find((e) => e.file === f)?.bytes ?? 0), 0);
    assert.ok(Math.abs(weight(s1) - weight(s2)) <= 100);
  });

  it("covers 100% of real test/ui/*.test.ts files across 2 shards without overlap", () => {
    const uiDir = new URL("./ui", import.meta.url);
    const actual = readdirSync(uiDir)
      .filter((name) => name.endsWith(".test.ts"))
      .map((name) => `test/ui/${name}`)
      .sort();
    const entries = discoverUiTestEntries(uiDir);
    const union = [...selectShardFiles(entries, 1, 2), ...selectShardFiles(entries, 2, 2)].sort();
    assert.deepEqual(union, actual);
  });

  it("rejects out-of-range shard arguments", () => {
    const entries = [{ file: "a.test.ts", bytes: 10 }];
    assert.throws(() => selectShardFiles(entries, 0, 2), RangeError);
    assert.throws(() => selectShardFiles(entries, 3, 2), RangeError);
    assert.throws(() => selectShardFiles(entries, 1, 0), RangeError);
  });
});

describe("D1 snapshot replay", () => {
  it("preserves quotes, line breaks, and Unicode losslessly through exec()", async () => {
    const src = await site();
    await bootstrap(src.env, src.messages);
    const tricky = "第一行 'quoted'\n第二行\r\n第三行 — 样例";
    await src.env.DB.prepare("UPDATE members SET bio = ? WHERE email = ?")
      .bind(tricky, src.env.OWNER)
      .run();
    const dump = await snapshot(src.env.DB);
    const dst = await site();
    await dst.env.DB.exec(dump);
    const row = await dst.env.DB.prepare("SELECT bio FROM members WHERE email = ?")
      .bind(src.env.OWNER)
      .first<{ bio: string }>();
    assert.equal(row?.bio, tricky);
  });
});
