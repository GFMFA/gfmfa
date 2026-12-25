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
      assert.throws(
        () => prepare(JSON.stringify({ ...core, [field]: invalid })),
        new RegExp(`PORTAL_CONFIG:.*${field}`),
      );
    }
  }
  for (const extra of [{ LOCALE: "{}" }, { MAX_BYTES: "1" }, { GRACE: "2" }, { OTHER: "x" }]) {
    assert.throws(
      () => prepare(JSON.stringify({ ...core, ...extra })),
      /PORTAL_CONFIG: unexpected field/,
    );
  }
  assert.throws(
    () =>
      prepare(
        JSON.stringify({
          ...core,
          APP_KEY: generateKeyPairSync("ed25519")
            .privateKey.export({ type: "pkcs8", format: "pem" })
            .toString(),
        }),
      ),
    /PORTAL_CONFIG\.APP_KEY: expected RSA private key/,
  );
  for (const suffix of [":443", ":8443", "/", "/path", "?q", "#hash"]) {
    assert.throws(
      () => prepare(JSON.stringify({ ...core, ORIGIN: core.ORIGIN + suffix })),
      /PORTAL_CONFIG:.*ORIGIN/,
    );
  }
  assert.throws(
    () => prepare(JSON.stringify({ ...core, ORIGIN: "http://private.portal.example" })),
    /PORTAL_CONFIG:.*ORIGIN/,
  );
  assert.throws(
    () => prepare(JSON.stringify({ ...core, FROM: "not-an-email" })),
    /PORTAL_CONFIG:.*FROM/,
  );
});

const defaults = { LOCALE: "{}", MAX_BYTES: "5368709120" };
test("optional settings complete the seventeen Worker bindings", () => {
  const expected = {
    ...core,
    APP_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
    ...defaults,
  };
  for (const settings of [undefined, "", "{}"]) {
    assert.deepEqual(prepare(raw, settings).secrets, expected);
  }
  for (const overrides of [{ LOCALE: '{"lang":"fr"}' }, { MAX_BYTES: "42" }]) {
    assert.deepEqual(prepare(raw, JSON.stringify(overrides)).secrets, {
      ...expected,
      ...overrides,
    });
  }
});

test("settings reject credentials, obsolete fields, invalid catalogs and unsafe limits with staged diagnostics", () => {
  for (const badJson of [" ", "{"]) {
    assert.throws(() => prepare(raw, badJson), /PORTAL_SETTINGS: invalid JSON/);
  }
  for (const nonObject of ["null", "[]", "false"]) {
    assert.throws(() => prepare(raw, nonObject), /PORTAL_SETTINGS: expected JSON object/);
  }
  for (const extra of [
    '{"OTHER":"1"}',
    '{"GRACE":"60"}',
    ...Object.keys(core).map((field) => JSON.stringify({ [field]: "private" })),
  ]) {
    assert.throws(() => prepare(raw, extra), /PORTAL_SETTINGS: unexpected field/);
  }
  for (const badLocaleJson of ["", "{"]) {
    assert.throws(
      () => prepare(raw, JSON.stringify({ LOCALE: badLocaleJson })),
      /PORTAL_SETTINGS\.LOCALE: invalid JSON/,
    );
  }
  for (const badLocaleSchema of ["[]", '{"unknown":"x"}', '{"ui":{"unknown":"x"}}', '{"lang":2}']) {
    assert.throws(
      () => prepare(raw, JSON.stringify({ LOCALE: badLocaleSchema })),
      /PORTAL_SETTINGS\.LOCALE: invalid schema/,
    );
  }
  for (const badLocaleType of [{}, null]) {
    assert.throws(
      () => prepare(raw, JSON.stringify({ LOCALE: badLocaleType })),
      /PORTAL_SETTINGS:.*LOCALE/,
    );
  }
  for (const value of [
    1,
    null,
    "",
    "0",
    "-1",
    "1.5",
    "1e2",
    "0x10",
    "+1",
    " 1",
    "9007199254740992",
  ]) {
    assert.throws(
      () => prepare(raw, JSON.stringify({ MAX_BYTES: value })),
      /PORTAL_SETTINGS:.*MAX_BYTES/,
    );
  }
});

test("CLI writes private files exclusively and reports secret-free staged diagnostics", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "portal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secretsPath = join(dir, "merged.json");
  const hostnamePath = join(dir, "hostname");
  const settings = '{"LOCALE":"{\\"lang\\":\\"private-lang\\"}","MAX_BYTES":"60"}';

  function run(
    PORTAL_CONFIG: string,
    PORTAL_SETTINGS: string,
    expectedStderr: RegExp | "",
    paths = [secretsPath, hostnamePath],
  ) {
    const result = spawnSync(process.execPath, ["operator.ts", ...paths], {
      env: { ...process.env, PORTAL_CONFIG, PORTAL_SETTINGS },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.stdout, "");
    if (expectedStderr === "") {
      assert.equal(result.stderr, "");
      assert.equal(result.status, 0);
    } else {
      assert.match(result.stderr, expectedStderr);
      assert.doesNotMatch(
        result.stderr,
        /private-|BEGIN RSA|BEGIN PRIVATE|owner@|sender@|merged\.json|hostname/,
      );
      assert.equal(result.status, 1);
    }
  }

  run("private-broken", settings, /^PORTAL_CONFIG: invalid JSON\n$/);
  run(raw, '{"private-field":"private-value"}', /^PORTAL_SETTINGS: unexpected field\n$/);
  run(
    JSON.stringify({ ...core, APP_KEY: "private-not-a-key" }),
    settings,
    /^PORTAL_CONFIG\.APP_KEY: invalid private key\n$/,
  );
  run(raw, '{"LOCALE":"{\\"lang\\":99}"}', /^PORTAL_SETTINGS\.LOCALE: invalid schema\n$/);
  run(raw, settings, /^Expected two output paths\n$/, [secretsPath]);
  for (const paths of [
    [secretsPath, dir],
    [secretsPath, secretsPath],
    [dir, hostnamePath],
  ]) {
    run(raw, settings, /^Output path error:/, paths);
    assert.equal(existsSync(secretsPath), false);
    assert.equal(existsSync(hostnamePath), false);
  }
  run(raw, settings, "");
  run(raw, "", /^Output path error: file already exists\n$/);
  assert.deepEqual(JSON.parse(readFileSync(secretsPath, "utf8")), prepare(raw, settings).secrets);
  assert.equal(readFileSync(hostnamePath, "utf8"), "private.portal.example");
});

let build = 0;
async function loadWorker(domain?: string, database?: string) {
  const previous = process.env;
  try {
    process.env = { ...previous };
    if (domain === undefined) delete process.env.PORTAL_DOMAIN;
    else process.env.PORTAL_DOMAIN = domain;
    if (database === undefined) delete process.env.PORTAL_DB;
    else process.env.PORTAL_DB = database;
    const config = await import(`../cloudflare.config.ts?build=${++build}`);
    return config.default.worker;
  } finally {
    process.env = previous;
  }
}

test("builds without a Custom Domain keep the Worker unexposed without PORTAL_DB", async () => {
  for (const domain of [undefined, "", "  "]) {
    const worker = await loadWorker(domain);
    assert.equal(worker.workersDev, false);
    assert.equal(worker.previewUrls, false);
    assert.equal(worker.domains, undefined);
    assert.equal("GRACE" in worker.env, false);
  }
});

test("a blank PORTAL_DB is omitted when building without a Custom Domain", async () => {
  const worker = await loadWorker(undefined, "  ");
  assert.equal(worker.env.DB.id, undefined);
});

test("a Custom Domain requires a non-blank PORTAL_DB", async () => {
  for (const database of [undefined, "", "  "]) {
    await assert.rejects(loadWorker("private.portal.example", database), {
      message: "PORTAL_DB is required when PORTAL_DOMAIN is set",
    });
  }
});

test("builds reject padded database IDs instead of changing the migration target", async () => {
  for (const database of [" test-db-id", "test-db-id ", " test-db-id "]) {
    await assert.rejects(loadWorker("private.portal.example", database), {
      message: "PORTAL_DB must not contain leading or trailing whitespace",
    });
  }
});

test("builds reject padded Custom Domains instead of changing the hostname", async () => {
  for (const domain of [" private.portal.example", "private.portal.example "]) {
    await assert.rejects(loadWorker(domain, "test-db-id"), {
      message: "PORTAL_DOMAIN must not contain leading or trailing whitespace",
    });
  }
});

test("a Custom Domain binds the target D1 database", async () => {
  const worker = await loadWorker("private.portal.example", "test-db-id");
  assert.equal(worker.workersDev, false);
  assert.equal(worker.previewUrls, false);
  assert.deepEqual(worker.domains, ["private.portal.example"]);
  assert.equal(worker.env.DB.type, "d1");
  assert.equal(worker.env.DB.id, "test-db-id");
});
