import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { fileURLToPath } from "node:url";

const seconds = new Map(Object.entries({
  composing: 45, live: 42, posts: 34, drive: 33, writing: 33, inspecting: 31, loading: 26,
  governance: 25, identity: 23, reading: 21, spaces: 20, refresh: 19, views: 19, activity: 18,
  batches: 17, "draft-labels": 17, stewardship: 17, drafts: 16, members: 16, visible: 16,
  organizing: 15, join: 9, "list-revalidation": 9, architecture: 7, captions: 4, session: 4,
}));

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
      bytes: (seconds.get(name.split(".")[0]) ?? 0) * 1024 || statSync(resolve(dirPath, name)).size,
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
    const tests = run({ files, concurrency: 3, timeout: 90000 });
    tests.on("test:fail", () => {
      process.exitCode = 1;
    });
    tests.compose(spec).pipe(process.stdout);
  }
}
