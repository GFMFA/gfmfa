import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { z } from "zod";
import type { prepare } from "./operator.ts";
import { runtime } from "./runtime.ts";
import { installation } from "./src/github.ts";
import { repository } from "./src/upstream.ts";

async function signed(html: string) {
  const bundle = await build({
    stdin: {
      contents:
        'import {signed} from "./src/attachments.ts";export default {async fetch(r){return Response.json(await signed(await r.text()))}}',
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    conditions: ["workerd"],
    write: false,
  });

  const mf = new Miniflare(
    convertV4MiniflareOptions({
      ...runtime,
      host: "127.0.0.1",
      port: 0,
      modules: true,
      script: bundle.outputFiles[0].text,
    }),
  );
  try {
    const response = await mf.dispatchFetch("https://probe.test/", { method: "POST", body: html });
    const links = z.array(z.string()).parse(await response.json());
    if (links.length !== 1) throw Error("Paste a private image on the sandbox issue");
    return links[0];
  } finally {
    await mf.dispose();
  }
}
async function status(url: string, timeout = 30000) {
  const r = await fetch(url, {
    headers: { Range: "bytes=0-0" },
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  await r.body?.cancel();
  return r.status;
}

export async function attachments(
  env: ReturnType<typeof prepare>["secrets"],
  number: number,
  clock = {
    now: () => performance.now(),
    wait: async (ms: number) => {
      await wait(ms);
    },
  },
) {
  async function read() {
    const { issue } = await repository<{ issue: { bodyHTML: string } }>(
      env,
      await installation(env),
      "issue(number:$number){bodyHTML}",
      ",$number:Int!",
      { number },
    );
    const url = new URL(await signed(issue.bodyHTML));
    assert.ok(url.search);
    return url;
  }
  const first = await read();
  const initial = await status(first.href);
  assert.ok([200, 206].includes(initial));
  const end = clock.now() + 1200000;
  while (clock.now() < end) {
    await clock.wait(Math.min(30000, end - clock.now()));
    const left = Math.floor(end - clock.now());
    if (left <= 0) break;
    const expired = await status(first.href, Math.min(left, 30000));
    if (clock.now() > end) break;
    if ([200, 206].includes(expired)) continue;
    assert.ok([401, 403, 404].includes(expired));
    const next = await read();
    assert.equal(first.origin + first.pathname, next.origin + next.pathname);
    const refreshed = await status(next.href);
    assert.ok([200, 206].includes(refreshed));
    return { initial, expired, refreshed };
  }
  throw Error("Attachment expiry timeout");
}
