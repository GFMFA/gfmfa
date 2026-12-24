import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepare } from "../operator.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const core = {
  REPO: "private/sandbox",
  CLIENT: "private-client",
  CLIENT_SECRET: "private-secret",
  INSTALLATION: "987654321",
  APP_KEY: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
  WEBHOOK: "private-webhook-".repeat(3),
  KEY: "private-key-".repeat(3),
  ORIGIN: "https://private.portal.example",
  FROM: "sender@mail.portal.example",
  SENDER: "Private Sender",
  OWNER: "owner@portal.example",
  DRIVE_CLIENT: "private-drive-client",
  DRIVE_SECRET: "private-drive-secret",
  DRIVE_ROOT: "private-root",
  DRIVE_REFRESH: "private-refresh",
};
const raw = JSON.stringify(core);

test("only the fifteen core fields identify a deployment and its RSA key", () => {
  const { secrets, hostname } = prepare(raw);
  assert.equal(hostname, "private.portal.example");
  assert.equal(secrets.APP_KEY, privateKey.export({ type: "pkcs8", format: "pem" }));
  for (const field of Object.keys(core)) {
    for (const invalid of [undefined, 123]) {
      assert.throws(() => prepare(JSON.stringify({ ...core, [field]: invalid })));
    }
  }
  for (const extra of [
    { LOCALE: "{}" },
    { MAX_BYTES: "1" },
    { GRACE: "2" },
    { OTHER: "x" },
    { APP_KEY: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) },
    ...[":443", ":8443", "/", "/path", "?q", "#hash"].map((suffix) => ({
      ORIGIN: core.ORIGIN + suffix,
    })),
    { ORIGIN: "http://private.portal.example" },
  ]) {
    assert.throws(() => prepare(JSON.stringify({ ...core, ...extra })), Object.keys(extra).join());
  }
});

const defaults = { LOCALE: "{}", MAX_BYTES: "5368709120", GRACE: "604800" };
test("optional settings complete the eighteen Worker bindings", () => {
  const expected = {
    ...core,
    APP_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
    ...defaults,
  };
  for (const settings of [undefined, "", "{}"]) {
    assert.deepEqual(prepare(raw, settings).secrets, expected);
  }
  for (const overrides of [
    { LOCALE: '{"lang":"fr"}' },
    { MAX_BYTES: "42", GRACE: "9007199254740991" },
  ]) {
    assert.deepEqual(prepare(raw, JSON.stringify(overrides)).secrets, {
      ...expected,
      ...overrides,
    });
  }
});

test("settings reject credentials, invalid catalogs and non-decimal or unsafe limits", () => {
  for (const input of [
    " ",
    "{",
    "null",
    "[]",
    "false",
    '{"OTHER":"1"}',
    ...Object.keys(core).map((field) => JSON.stringify({ [field]: "private" })),
    ...[{}, null, "", "{", "[]", '{"unknown":"x"}', '{"ui":{"unknown":"x"}}', '{"lang":2}'].map(
      (LOCALE) => JSON.stringify({ LOCALE }),
    ),
    ...["GRACE", "MAX_BYTES"].flatMap((field) =>
      [1, null, "", "0", "-1", "1.5", "1e2", "0x10", "+1", " 1", "9007199254740992"].map((value) =>
        JSON.stringify({ [field]: value }),
      ),
    ),
  ])
    assert.throws(() => prepare(raw, input));
});

test("CLI writes private files exclusively and stays silent even on malformed input", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "portal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secretsPath = join(dir, "merged.json");
  const hostnamePath = join(dir, "hostname");
  const settings = '{"LOCALE":"{\\"lang\\":\\"private-lang\\"}","GRACE":"60"}';
  function run(
    PORTAL_CONFIG: string,
    PORTAL_SETTINGS: string,
    success: boolean,
    paths = [secretsPath, hostnamePath],
  ) {
    const result = spawnSync(process.execPath, ["operator.ts", ...paths], {
      env: { ...process.env, PORTAL_CONFIG, PORTAL_SETTINGS },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, success ? "" : "Invalid Portal configuration or output path\n");
    assert.equal(result.status, success ? 0 : 1);
  }
  run("private-broken", settings, false);
  run(raw, '{"private-field":"private-value"}', false);
  for (const paths of [
    [secretsPath],
    [secretsPath, dir],
    [secretsPath, secretsPath],
    [dir, hostnamePath],
  ]) {
    run(raw, settings, false, paths);
    assert.equal(existsSync(secretsPath), false);
    assert.equal(existsSync(hostnamePath), false);
  }
  run(raw, settings, true);
  run(raw, "", false);
  assert.deepEqual(JSON.parse(readFileSync(secretsPath, "utf8")), prepare(raw, settings).secrets);
  assert.equal(readFileSync(hostnamePath, "utf8"), "private.portal.example");
});

test("only a supplied Custom Domain exposes the Worker", async () => {
  const previous = process.env.PORTAL_DOMAIN;
  try {
    for (const hostname of [undefined, "", "private.portal.example"]) {
      if (hostname === undefined) delete process.env.PORTAL_DOMAIN;
      else process.env.PORTAL_DOMAIN = hostname;
      const {
        default: { worker },
      } = await import(`../cloudflare.config.ts?domain=${hostname}`);
      assert.equal(worker.workersDev, false);
      assert.equal(worker.previewUrls, false);
      assert.deepEqual(worker.domains, hostname ? [hostname] : undefined);
    }
  } finally {
    if (previous === undefined) delete process.env.PORTAL_DOMAIN;
    else process.env.PORTAL_DOMAIN = previous;
  }
});
