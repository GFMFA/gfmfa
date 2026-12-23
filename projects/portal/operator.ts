import { createPrivateKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { z } from "zod";
import { catalog } from "./src/core.ts";

const value = z.string().trim().min(1);
const shape = z.strictObject({
  REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  CLIENT: value,
  CLIENT_SECRET: value,
  INSTALLATION: z.string().regex(/^\d+$/),
  APP_KEY: value,
  WEBHOOK: z.string().min(32),
  KEY: z.string().min(32),
  ORIGIN: z.url().refine((v) => v.startsWith("https://") && new URL(v).origin === v),
  FROM: z.email().refine((v) => v.split("@")[1].split(".").length >= 3),
  SENDER: value,
  OWNER: z.email().toLowerCase(),
  DRIVE_CLIENT: value,
  DRIVE_SECRET: value,
  DRIVE_ROOT: value,
  DRIVE_REFRESH: value,
  LOCALE: z.string().default("{}"),
  MAX_BYTES: z.string().default("5368709120"),
  GRACE: z.string().default("604800"),
});
function validate(raw: string) {
  const result = shape.safeParse(JSON.parse(raw));
  if (!result.success)
    throw Error(
      `Check configuration fields ${result.error.issues.map((i) => i.path.join(".")).join(", ")}`,
    );
  const data = result.data;
  const key = createPrivateKey(data.APP_KEY);
  if (key.asymmetricKeyType !== "rsa") throw Error("Expected RSA");
  data.APP_KEY = key.export({ format: "pem", type: "pkcs8" }).toString();
  catalog.strict().parse(JSON.parse(data.LOCALE));
  for (const n of [data.GRACE, data.MAX_BYTES])
    if (!Number.isSafeInteger(Number(n)) || Number(n) <= 0)
      throw Error("Use positive whole numbers");
  return data;
}
const mode = process.argv[2];
if (mode === "ci") {
  const input = process.env.PORTAL_CONFIG;
  const path = process.argv[3];
  if (!input || !path) throw Error("Missing configuration");
  try {
    writeFileSync(path, JSON.stringify(validate(input)), { flag: "wx", mode: 0o600 });
  } catch {
    throw Error("Invalid Portal configuration or output path");
  }
} else if (mode === "wizard") {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const steps = [
      "Activate Workers Paid. Create a D1 database and a queue named <worker>-events. Record PORTAL_DB and PORTAL_WORKER.",
      "Configure the Worker domain. Verify a dedicated sending subdomain with Cloudflare Email Sending. Set FROM, SENDER, ORIGIN and the initial admin OWNER.",
      "Install a GitHub App on the private repository only. Grant read-only metadata and contents, read/write discussions, issues and organization projects. Enable expiring user tokens. Use ORIGIN/callback and ORIGIN/webhook. Subscribe to discussion, discussion comment, issues and issue comment events.",
      "Configure Google OAuth in Production. Use offline drive.file access and create the dedicated root with that client. Keep the refresh token private.",
      `Prepare a private JSON file outside the checkout. See docs/operations.md under Private configuration for required and optional values. Supported string fields are ${Object.keys(shape.shape).join(", ")}. Use separate random KEY and WEBHOOK values. APP_KEY accepts the downloaded RSA PEM. LOCALE is a JSON string.`,
    ];
    for (const step of steps) await terminal.question(`${step}\nPress Enter when ready. `);
    const path = await terminal.question(
      "Enter the path to the private file. Keep secret values in the file. ",
    );
    const data = validate(readFileSync(path, "utf8"));
    const output = `${path}.validated`;
    writeFileSync(output, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    console.log(
      "Saved the validated configuration with a PKCS#8 key. For the sandbox, follow Deploy the sandbox and Acceptance evidence in docs/operations.md. For production, follow Release to production in the same guide to set Actions secrets and variables and check deployment gates.",
    );
  } finally {
    terminal.close();
  }
} else throw Error("Choose wizard or ci");
