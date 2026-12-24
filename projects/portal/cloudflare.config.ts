import { bindings, defineConfig, triggers } from "cf/config";
import { runtime } from "./runtime.ts";

const name = process.env.PORTAL_WORKER ?? "portal";
const hostname = process.env.PORTAL_DOMAIN;
const queue = `${name}-events`;
export default defineConfig({
  worker: {
    ...runtime,
    name,
    workersDev: false,
    previewUrls: false,
    ...(hostname ? { domains: [hostname] } : {}),
    entrypoint: "./src/worker.ts",
    env: {
      APP_KEY: bindings.secret(),
      CLIENT: bindings.secret(),
      CLIENT_SECRET: bindings.secret(),
      INSTALLATION: bindings.secret(),
      KEY: bindings.secret(),
      REPO: bindings.secret(),
      OWNER: bindings.secret(),
      ORIGIN: bindings.secret(),
      SENDER: bindings.secret(),
      FROM: bindings.secret(),
      WEBHOOK: bindings.secret(),
      DRIVE_REFRESH: bindings.secret(),
      DRIVE_ROOT: bindings.secret(),
      DRIVE_CLIENT: bindings.secret(),
      DRIVE_SECRET: bindings.secret(),
      GRACE: bindings.secret(),
      MAX_BYTES: bindings.secret(),
      LOCALE: bindings.secret(),
      DB: bindings.d1({ id: process.env.PORTAL_DB }),
      EMAIL: bindings.sendEmail(),
      EVENTS: bindings.queue({ name: queue }),
    },
    triggers: [
      triggers.scheduled({ schedule: "17 */6 * * *" }),
      triggers.queue({ name: queue, maxBatchSize: 5 }),
    ],
    observability: { enabled: true, traces: { enabled: true } },
    placement: { mode: "smart" },
  },
});
