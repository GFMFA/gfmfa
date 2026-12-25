import { createPrivateKey } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { catalog } from "./src/core.ts";

export class ConfigError extends Error {}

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
  FROM: z.email().refine((v) => (v.split("@")[1]?.split(".").length ?? 0) >= 3),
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
});

const CORE_FIELDS = new Set(Object.keys(core.shape));
const SETTINGS_FIELDS = new Set(Object.keys(settings.shape));

function parseJson(raw: string, layer: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new ConfigError(`${layer}: invalid JSON`);
  }
}

function parseLayer<T>(
  raw: string,
  layer: string,
  schema: z.ZodType<T>,
  knownFields: Set<string>,
): T {
  const parsed = parseJson(raw, layer);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`${layer}: expected JSON object`);
  }
  const result = schema.safeParse(parsed);
  if (result.success) return result.data;
  if (result.error.issues.some((issue) => issue.code === "unrecognized_keys")) {
    throw new ConfigError(`${layer}: unexpected field`);
  }
  const fields = [
    ...new Set(
      result.error.issues
        .map((issue) => String(issue.path[0] ?? ""))
        .filter((field) => knownFields.has(field)),
    ),
  ];
  if (fields.length) {
    throw new ConfigError(`${layer}: invalid field ${fields.join(", ")}`);
  }
  throw new ConfigError(`${layer}: invalid schema`);
}

function parseLocale(raw: string) {
  const parsed = parseJson(raw, "PORTAL_SETTINGS.LOCALE");
  const result = catalog.strict().safeParse(parsed);
  if (!result.success) throw new ConfigError("PORTAL_SETTINGS.LOCALE: invalid schema");
}

function normalizeAppKey(pem: string): string {
  let key: ReturnType<typeof createPrivateKey>;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new ConfigError("PORTAL_CONFIG.APP_KEY: invalid private key");
  }
  if (key.asymmetricKeyType !== "rsa") {
    throw new ConfigError("PORTAL_CONFIG.APP_KEY: expected RSA private key");
  }
  return key.export({ format: "pem", type: "pkcs8" }).toString();
}

export function prepare(input: string, overrides?: string) {
  const coreSecrets = parseLayer(input, "PORTAL_CONFIG", core, CORE_FIELDS);
  const settingSecrets = parseLayer(
    overrides === undefined || overrides === "" ? "{}" : overrides,
    "PORTAL_SETTINGS",
    settings,
    SETTINGS_FIELDS,
  );
  parseLocale(settingSecrets.LOCALE);
  const secrets = {
    ...coreSecrets,
    ...settingSecrets,
    APP_KEY: normalizeAppKey(coreSecrets.APP_KEY),
  };
  return { secrets, hostname: new URL(secrets.ORIGIN).hostname };
}

function save(secretsPath: string, hostnamePath: string, deployment: ReturnType<typeof prepare>) {
  const created: string[] = [];
  function write(path: string, value: string) {
    let fd: number;
    try {
      fd = openSync(path, "wx", 0o600);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "EEXIST") throw new ConfigError("Output path error: file already exists");
      if (code === "EISDIR") throw new ConfigError("Output path error: target is a directory");
      throw new ConfigError("Output path error: cannot create file");
    }
    created.push(path);
    try {
      writeFileSync(fd, value);
    } catch {
      throw new ConfigError("Output path error: cannot write file");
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
    if (!secretsPath || !hostnamePath || process.argv.length !== 4) {
      throw new ConfigError("Expected two output paths");
    }
    const deployment = prepare(process.env.PORTAL_CONFIG ?? "", process.env.PORTAL_SETTINGS);
    save(secretsPath, hostnamePath, deployment);
  } catch (error) {
    const message =
      error instanceof ConfigError ? error.message : "Invalid Portal configuration or output path";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
