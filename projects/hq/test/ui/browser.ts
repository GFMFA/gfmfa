import { once } from "node:events";
import { createServer } from "node:https";
import { join, resolve } from "node:path";
import { after, type TestContext } from "node:test";
import {
  type Browser,
  type BrowserContext,
  type Request as BrowserRequest,
  chromium,
  type Page,
} from "playwright";
import { generate } from "selfsigned";
import worker from "../../src/index.ts";
import { bootstrap, type Site, site, snapshot } from "../site.ts";

let sharedBrowser: Promise<Browser> | undefined;
function getBrowser(): Promise<Browser> {
  if (!sharedBrowser) {
    sharedBrowser = chromium.launch({ args: ["--no-proxy-server"] }).catch((err) => {
      sharedBrowser = undefined;
      throw err;
    });
  }
  return sharedBrowser;
}
after(async () => {
  if (!sharedBrowser) return;
  const browser = await sharedBrowser;
  sharedBrowser = undefined;
  await browser.close();
});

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

// Use the same Worker as the HTTPS server. Node may resolve *.localhost outside loopback.
export async function localReply(env: Site["env"], request: BrowserRequest) {
  const payload = request.postDataBuffer();
  const response = await worker.fetch(
    new Request(request.url(), {
      method: request.method(),
      headers: await request.allHeaders(),
      body: payload && new Uint8Array(payload),
    }),
    env,
  );
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: Buffer.from(await response.arrayBuffer()),
  };
}

export async function capture(page: Page, name: string) {
  if (process.env.HQ_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.HQ_SCREENSHOTS, `${name}.png`) });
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
  const contexts: BrowserContext[] = [];
  t.after(async () => {
    const cleanupErrors: unknown[] = [];
    try {
      for (const ctx of contexts) {
        try {
          for (const ctxPage of ctx.pages()) {
            await ctxPage.unrouteAll({ behavior: "ignoreErrors" });
          }
          await ctx.unrouteAll({ behavior: "ignoreErrors" });
        } catch (err) {
          cleanupErrors.push(err);
        } finally {
          try {
            await ctx.close();
          } catch (err) {
            cleanupErrors.push(err);
          }
        }
      }
    } finally {
      server.close();
      server.closeAllConnections();
      await Promise.all(active);
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, "Browser context cleanup failed");
    }
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  env.MEDIA_ORIGIN = `https://media.hq.localhost:${address.port}`;
  env.ORIGIN = `https://app.hq.localhost:${address.port}`;
  const rawBrowser = await getBrowser();
  const context = await rawBrowser.newContext({
    ignoreHTTPSErrors: true,
    locale: "zh-CN",
    colorScheme: phone ? "dark" : "light",
    isMobile: phone,
    hasTouch: phone,
    viewport: phone ? { width: 375, height: 812 } : { width: 1440, height: 940 },
  });
  contexts.push(context);
  const page = await context.newPage();
  const browser = {
    async newPage(...args: Parameters<Browser["newPage"]>): Promise<Page> {
      const extraPage = await rawBrowser.newPage(...args);
      contexts.push(extraPage.context());
      return extraPage;
    },
  };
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

// Only signed-in scenarios share the initial data. Admission and clock tests start with visit().
let ownerSeed: { sql: string; me: string; key: string; messages: Site["messages"] } | undefined;

async function signedInOwner({ env, messages }: Site) {
  if (ownerSeed) {
    const seed = ownerSeed;
    env.KEY = seed.key;
    await env.DB.exec(seed.sql);
    messages.push(...structuredClone(seed.messages));
    return seed.me;
  }

  const me = await bootstrap(env, messages);
  ownerSeed ??= {
    me,
    sql: await snapshot(env.DB),
    key: env.KEY,
    messages: structuredClone(messages),
  };
  return me;
}

export async function open(t: TestContext, phone = false) {
  const setup = await visit(t, phone);
  const me = await signedInOwner(setup);
  await session(setup.page, setup.env.ORIGIN, me);
  return { ...setup, me };
}
