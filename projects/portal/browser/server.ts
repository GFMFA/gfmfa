import { generateKeyPairSync } from "node:crypto";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { runtime } from "../runtime.ts";

const bundle = await build({
  entryPoints: ["browser/local.ts"],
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
    port: 8793,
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
for (const migration of await readD1Migrations("migrations"))
  await db.batch(migration.queries.map((q) => db.prepare(q)));
console.log(await mf.ready);
