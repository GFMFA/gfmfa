import { generateKeyPairSync } from "node:crypto";
import { createServer, request } from "node:http";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { runtime } from "../runtime.ts";
import { auth } from "../src/auth.ts";

const bundle = await build({
  entryPoints: ["browser/local.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  conditions: ["workerd"],
  write: false,
});
const migrations = await readD1Migrations("migrations");

async function fresh() {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      ...runtime,
      host: "127.0.0.1",
      port: 0,
      modules: true,
      script: bundle.outputFiles[0].text,
      assets: {
        directory: "dist/browser",
        binding: "ASSETS",
        routerConfig: { has_user_worker: true },
      },
      d1Databases: ["DB"],
      bindings: {
        APP_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
          .privateKey.export({ type: "pkcs8", format: "pem" })
          .toString(),
      },
    }),
  );
  const db = await mf.getD1Database("DB");
  for (const migration of migrations) await db.batch(migration.queries.map((q) => db.prepare(q)));
  return { mf, db, endpoint: await mf.ready };
}

// A new runtime resets D1 and all provider state without coupling tests to the schema.
let current = await fresh();
let drop = false;
createServer(async (req, res) => {
  if (req.headers.host !== "127.0.0.1:8793") return res.writeHead(403).end();
  if (req.method === "POST" && req.url?.startsWith("/__test/")) {
    if (req.headers["x-portal-test"] !== "1") return res.writeHead(403).end();
    if (req.url === "/__test/reset") {
      await current.mf.dispose();
      current = await fresh();
      drop = false;
      return res.writeHead(204).end();
    }
    if (req.url === "/__test/activation") {
      // Capture the message body against the same D1 database as the browser Worker.
      const email = "owner@example.test";
      let message = "";
      const response = await auth.request(
        "/auth/start",
        { method: "POST", body: JSON.stringify({ email }) },
        {
          DB: current.db,
          OWNER: email,
          ORIGIN: "http://127.0.0.1:8793",
          KEY: "fixture",
          EMAIL: {
            async send({ text }: { text: string }) {
              message = text;
            },
          },
        },
      );
      return res.writeHead(response.status).end(message);
    }
    if (req.url === "/__test/drop") {
      drop = true;
      return res.writeHead(204).end();
    }
  }
  const upstream = request(
    current.endpoint,
    { path: req.url, method: req.method, headers: req.headers },
    (response) => {
      // Drop only after a successful Worker response, never before dispatch.
      if (drop && req.method === "POST" && response.statusCode === 200) {
        drop = false;
        response.resume();
        // Sending headers prevents Chromium from transparently retrying a reused socket.
        res.writeHead(200, { "Content-Type": "application/json" }).end();
        return;
      }
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    },
  );
  upstream.on("error", (error) => res.destroy(error));
  req.pipe(upstream);
}).listen(8793, "127.0.0.1");
