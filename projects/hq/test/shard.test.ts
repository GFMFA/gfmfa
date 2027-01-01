import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "hq-shards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ui = join(dir, "test", "ui");
  mkdirSync(ui, { recursive: true });
  copyFileSync(new URL("./ui/shard.ts", import.meta.url), join(ui, "shard.ts"));
  const log = join(dir, "executed.txt");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (index: number, count: number) =>
    spawnSync(process.execPath, ["test/ui/shard.ts", String(index), String(count)], {
      cwd: dir,
      env,
      encoding: "utf8",
      timeout: 30000,
    });
  return { ui, log, run };
}

it("runs each UI test file once across balanced shards", (t) => {
  const { ui, log, run } = fixture(t);
  const sizes = [3000, 3000, 2000, 1500, 1000];
  for (const [i, bytes] of sizes.entries()) {
    const source = `import { appendFileSync } from "node:fs";
appendFileSync("executed.txt", "${i}\\n");`;
    writeFileSync(join(ui, `${i}.test.ts`), source.padEnd(bytes));
  }
  const groups: string[][] = [];
  for (let index = 1; index <= 2; index++) {
    writeFileSync(log, "");
    const result = run(index, 2);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    groups.push(readFileSync(log, "utf8").trim().split("\n"));
  }
  assert.deepEqual(groups.flat().sort(), ["0", "1", "2", "3", "4"]);
  const weight = (group: string[]) => group.reduce((total, id) => total + sizes[Number(id)], 0);
  assert.ok(Math.abs(weight(groups[0]) - weight(groups[1])) <= Math.min(...sizes));
});

it("rejects invalid shards and propagates a failing UI test", (t) => {
  const { ui, run } = fixture(t);
  writeFileSync(join(ui, "failure.test.ts"), 'throw new Error("UI fixture failed");');
  for (const [index, count] of [
    [0, 2],
    [3, 2],
    [1, 0],
  ]) {
    const result = run(index, count);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid shard specification|usage:/);
  }
  const failed = run(1, 1);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stdout + failed.stderr, /UI fixture failed/);
});
