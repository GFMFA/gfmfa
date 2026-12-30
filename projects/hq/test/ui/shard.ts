import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface TestFileEntry {
  readonly file: string;
  readonly bytes: number;
}

export function discoverUiTestEntries(uiDir: string | URL): TestFileEntry[] {
  const dirPath = uiDir instanceof URL ? fileURLToPath(uiDir) : uiDir;
  return readdirSync(dirPath)
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => ({
      file: `test/ui/${name}`,
      bytes: statSync(resolve(dirPath, name)).size,
    }));
}

export function selectShardFiles(
  entries: readonly TestFileEntry[],
  shardIndex: number,
  shardCount: number,
): string[] {
  if (
    !Number.isInteger(shardCount) ||
    shardCount < 1 ||
    !Number.isInteger(shardIndex) ||
    shardIndex < 1 ||
    shardIndex > shardCount
  ) {
    throw new RangeError(`Invalid shard specification: index=${shardIndex}, count=${shardCount}`);
  }
  const sorted = [...entries].sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  const buckets = Array.from({ length: shardCount }, () => ({ bytes: 0, files: [] as string[] }));
  for (const entry of sorted) {
    let target = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].bytes < target.bytes) target = buckets[i];
    }
    target.bytes += entry.bytes;
    target.files.push(entry.file);
  }
  return buckets[shardIndex - 1].files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [rawIndex = "", rawCount = ""] = process.argv.slice(2);
  if (!/^[1-9]\d*$/.test(rawIndex) || !/^[1-9]\d*$/.test(rawCount)) {
    throw new RangeError("usage: node test/ui/shard.ts <shardIndex> <shardCount>");
  }
  const entries = discoverUiTestEntries(new URL(".", import.meta.url));
  if (entries.length === 0) {
    throw new Error("No UI test files found under test/ui/");
  }
  const files = selectShardFiles(entries, Number(rawIndex), Number(rawCount));
  if (files.length === 0) {
    process.exitCode = 0;
  } else {
    const result = spawnSync(
      process.execPath,
      ["--test", "--test-concurrency=3", "--test-timeout=90000", ...files],
      { stdio: "inherit" },
    );
    if (result.error) throw result.error;
    if (result.signal) {
      throw new Error(`UI test runner terminated by signal ${result.signal}`);
    }
    process.exitCode = result.status ?? 1;
  }
}
