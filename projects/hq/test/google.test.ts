import assert from "node:assert/strict";
import { test } from "node:test";
import { bounded } from "../src/google.ts";

test("a short response fits even when its byte ceiling exceeds any possible allocation", async () => {
  const storage = new Uint8Array(4 * 1024 * 1024);
  const chunk = storage.subarray(17, 18);
  const expected = Uint8Array.of(8, 5, 1, 3, 4, 2, 7);
  let offset = 0;
  const body = new ReadableStream(
    {
      pull(controller) {
        if (offset === expected.length) return controller.close();
        chunk[0] = expected[offset++];
        controller.enqueue(chunk);
      },
    },
    { highWaterMark: 0 },
  );
  const data = await bounded(new Response(body), Number.MAX_SAFE_INTEGER);
  assert.deepEqual(new Uint8Array(data), expected);
});

test("a thumbnail crossing the limit by one byte cancels the provider stream", async () => {
  const limit = 2 * 1024 * 1024;
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(limit));
      controller.enqueue(Uint8Array.of(1));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(bounded(new Response(body), limit), { status: 413 });
  assert.ok(cancelled);
});

test("a dropped connection rejects the partial thumbnail", async () => {
  const dropped = new Error("connection dropped");
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2, 3));
    },
    pull(controller) {
      controller.error(dropped);
    },
  });
  await assert.rejects(bounded(new Response(body), 3), dropped);
});
