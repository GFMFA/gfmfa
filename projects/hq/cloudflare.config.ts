import { bindings, defineConfig, type InferEnv, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const origin = process.env.ORIGIN || "https://hq.test";
const media = process.env.MEDIA_ORIGIN || "https://media.hq.test";
const maintenance = process.env.HQ_MAINTENANCE || "open";

const config = defineConfig({
  worker: {
    name: "hq",
    compatibilityDate: "2026-12-28",
    entrypoint,
    workersDev: false,
    previewUrls: false,
    domains:
      process.env.ORIGIN && process.env.MEDIA_ORIGIN
        ? [new URL(origin).hostname, new URL(media).hostname]
        : [],
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
    observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },
    assets: {
      runWorkerFirst: maintenance === "open" ? ["/*", "!/assets/*"] : true,
      htmlHandling: "none",
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: process.env.HQ_D1_ID }),
      VAULT: bindings.r2({ name: process.env.HQ_R2_BUCKET }),
      EMAIL: bindings.sendEmail(),
      OWNER: bindings.secret(),
      KEY: bindings.secret(),
      GOOGLE_REFRESH_TOKEN: bindings.secret(),
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      DRIVE_ROOT: bindings.secret(),
      MAINTENANCE: bindings.text(maintenance),
      MAX_BYTES: bindings.text(process.env.MAX_BYTES || "1073741824"),
      MEDIA_ORIGIN: bindings.text(media),
      ORIGIN: bindings.text(origin),
      FROM: bindings.secret(),
      ORG_SHORT_NAME: bindings.text(process.env.ORG_SHORT_NAME ?? ""),
    },
  },
});
export default config;
export type Env = InferEnv<typeof config.worker>;
