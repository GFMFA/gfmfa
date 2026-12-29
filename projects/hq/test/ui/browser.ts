import { once } from "node:events";
import { createServer } from "node:https";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { generate } from "selfsigned";
import worker from "../../src/index.ts";
import { bootstrap, site } from "../site.ts";

let certPromise: ReturnType<typeof generate> | undefined;
function localCert() {
  certPromise ??= generate([{ name: "commonName", value: "app.hq.localhost" }], {
    keySize: 2048,
    algorithm: "sha256",
    extensions: [
      {
        name: "subjectAltName",
        altNames: [
          { type: 2, value: "app.hq.localhost" },
          { type: 2, value: "media.hq.localhost" },
        ],
      },
    ],
  });
  return certPromise;
}

export async function capture(page: Page, name: string) {
  if (process.env.HQ_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.HQ_SCREENSHOTS, `${name}.png`) });
}

// Sample a narrow strip relative to the visible control's midline, including outside its bounds.
export async function colorsAt(item: Locator, offset: number, width = 1, vertical = 0) {
  const page = item.page();
  const box = await item.boundingBox();
  if (!box) throw new Error("Missing visible target");
  const image = await page.screenshot({
    animations: "disabled",
    scale: "css",
    clip: {
      x: Math.round(box.x + offset),
      y: Math.floor(box.y + box.height / 2 + vertical),
      width,
      height: 1,
    },
  });
  return page.evaluate(
    async (raw) => {
      const bitmap = await createImageBitmap(
        new Blob([new Uint8Array(raw)], { type: "image/png" }),
      );
      const ctx = new OffscreenCanvas(bitmap.width, 1).getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(bitmap, 0, 0);
      const row = ctx.getImageData(0, 0, bitmap.width, 1).data;
      return Array.from({ length: bitmap.width }, (_, i) =>
        Array.from(row.slice(i * 4, i * 4 + 3)),
      );
    },
    [...image],
  );
}

export async function visit(t: TestContext, phone = false) {
  const { env, messages } = await site(resolve(".cloudflare/output/v1/workers/default/assets"));
  const pair = await localCert();
  const active = new Set<Promise<void>>();
  const server = createServer({ key: pair.private, cert: pair.cert }, async (req, res) => {
    const pending = Promise.withResolvers<void>();
    active.add(pending.promise);
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers))
        if (typeof value === "string") headers.set(key, value);
      const request = new Request(`https://${req.headers.host}${req.url}`, {
        method: req.method,
        headers,
        body: chunks.length ? new Uint8Array(Buffer.concat(chunks)) : undefined,
      });
      const response = await worker.fetch(request, env);
      response.headers.forEach((v, k) => {
        if (!["content-encoding", "content-length"].includes(k)) res.setHeader(k, v);
      });
      res.statusCode = response.status;
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      res.writeHead(500);
      res.end();
    } finally {
      active.delete(pending.promise);
      pending.resolve();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let opened: Browser | undefined;
  t.after(async () => {
    try {
      await opened?.close();
    } finally {
      server.close();
      server.closeAllConnections();
      await Promise.all(active);
    }
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  env.MEDIA_ORIGIN = `https://media.hq.localhost:${address.port}`;
  env.ORIGIN = `https://app.hq.localhost:${address.port}`;
  const browser = await chromium.launch({ args: ["--no-proxy-server"] });
  opened = browser;
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    locale: "zh-CN",
    colorScheme: phone ? "dark" : "light",
    isMobile: phone,
    hasTouch: phone,
    viewport: phone ? { width: 375, height: 812 } : { width: 1440, height: 940 },
  });
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => console.error(error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  return { page, env, messages, browser };
}

export async function session(page: Page, origin: string, token: string) {
  await page.context().addCookies([
    {
      name: "__Host-hq",
      value: token,
      url: `${origin}/`,
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

export async function open(t: TestContext, phone = false) {
  const setup = await visit(t, phone);
  const me = await bootstrap(setup.env, setup.messages);
  await session(setup.page, setup.env.ORIGIN, me);
  return { ...setup, me };
}
