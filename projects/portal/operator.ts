import { createPrivateKey } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { catalog } from "./src/core.ts";

const value = z.string().trim().min(1);
const core = z.strictObject({
  REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  CLIENT: value,
  CLIENT_SECRET: value,
  INSTALLATION: z.string().regex(/^\d+$/),
  APP_KEY: value,
  WEBHOOK: z.string().min(32),
  KEY: z.string().min(32),
  ORIGIN: z.string().refine((v) => {
    const url = URL.parse(v);
    return url?.protocol === "https:" && !url.port && url.origin === v;
  }),
  FROM: z.email().refine((v) => v.split("@")[1].split(".").length >= 3),
  SENDER: value,
  OWNER: z.email().toLowerCase(),
  DRIVE_CLIENT: value,
  DRIVE_SECRET: value,
  DRIVE_ROOT: value,
  DRIVE_REFRESH: value,
});

const positive = z
  .string()
  .regex(/^\d+$/)
  .refine((v) => Number.isSafeInteger(Number(v)) && Number(v) > 0);
const settings = z.strictObject({
  LOCALE: z.string().default("{}"),
  MAX_BYTES: positive.default("5368709120"),
  GRACE: positive.default("604800"),
});

export function prepare(input: string, overrides?: string) {
  const secrets = {
    ...core.parse(JSON.parse(input)),
    ...settings.parse(JSON.parse(overrides || "{}")),
  };
  catalog.strict().parse(JSON.parse(secrets.LOCALE));
  const key = createPrivateKey(secrets.APP_KEY);
  if (key.asymmetricKeyType !== "rsa") throw Error("Expected RSA");
  secrets.APP_KEY = key.export({ format: "pem", type: "pkcs8" }).toString();
  return { secrets, hostname: new URL(secrets.ORIGIN).hostname };
}

function save(secretsPath: string, hostnamePath: string, deployment: ReturnType<typeof prepare>) {
  const created: string[] = [];
  function write(path: string, value: string) {
    const fd = openSync(path, "wx", 0o600);
    created.push(path);
    try {
      writeFileSync(fd, value);
    } finally {
      closeSync(fd);
    }
  }
  try {
    write(hostnamePath, deployment.hostname);
    write(secretsPath, JSON.stringify(deployment.secrets));
  } catch (error) {
    for (const path of created.reverse()) unlinkSync(path);
    throw error;
  }
}

if (import.meta.main) {
  try {
    const [secretsPath, hostnamePath] = process.argv.slice(2);
    if (!secretsPath || !hostnamePath || process.argv.length !== 4)
      throw Error("Expected two output paths");
    const deployment = prepare(process.env.PORTAL_CONFIG ?? "", process.env.PORTAL_SETTINGS);
    save(secretsPath, hostnamePath, deployment);
  } catch {
    process.stderr.write("Invalid Portal configuration or output path\n");
    process.exitCode = 1;
  }
}
