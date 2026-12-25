import { bindings, defineConfig, triggers } from "cf/config";
import { runtime } from "./runtime.ts";

function buildTarget(key: "PORTAL_DOMAIN" | "PORTAL_DB") {
  const value = process.env[key];
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (value !== trimmed) {
    throw new Error(`${key} must not contain leading or trailing whitespace`);
  }
  return value;
}

const name = process.env.PORTAL_WORKER ?? "portal";
const hostname = buildTarget("PORTAL_DOMAIN");
const databaseId = buildTarget("PORTAL_DB");
const queue = `${name}-events`;

if (hostname && !databaseId) {
  throw new Error("PORTAL_DB is required when PORTAL_DOMAIN is set");
}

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
      MAX_BYTES: bindings.secret(),
      LOCALE: bindings.secret(),
      DB: bindings.d1({ id: databaseId }),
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
