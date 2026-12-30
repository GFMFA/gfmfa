import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it } from "node:test";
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
    const s1 = selectShardFiles(entries, 1, 2);
    const s2 = selectShardFiles(entries, 2, 2);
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
