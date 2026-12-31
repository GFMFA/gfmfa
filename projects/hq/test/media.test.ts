import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { app, exchange, google, png, stored, upload } from "./provider.ts";
import { bootstrap, org, pair, site } from "./site.ts";

// #107 and https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS
// https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
test("single-use media exchange is host-only, short lived and origin-bound", async (t) => {
  const { env, messages } = await site();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 3, 1) });
  const client = app(env, await bootstrap(env, messages));
  const grant = async () => {
    const issued = await client.post("mediaCode", {});
    assert.equal(issued.status, 200);
    return issued.json<{ code: string; origin: string }>();
  };
  const { code, origin } = await grant();
  assert.equal(origin, "https://media.hq.test");
  const redeem = (value: string, from = env.ORIGIN) =>
    worker.fetch(
      new Request(`${origin}/exchange`, {
        method: "POST",
        headers: { origin: from, "content-type": "text/plain" },
        body: value,
      }),
      env,
    );
  assert.equal((await redeem(code, "https://other.test")).status, 403);
  const response = await redeem(code);
  assert.equal(response.ok, true);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), env.ORIGIN);
  assert.equal(response.headers.get("Access-Control-Allow-Credentials"), "true");
  assert.match(response.headers.get("Cache-Control") ?? "", /private, no-store/);
  const cookie = response.headers.get("Set-Cookie") ?? "";
  assert.match(cookie, /^__Host-media=.+/);
  for (const value of ["Secure", "Path=/", "SameSite=Lax", "HttpOnly"])
    assert.ok(cookie.split(/;\s*/).includes(value));
  assert.doesNotMatch(cookie, /Domain=|__Host-hq=/i);
  assert.equal((await redeem(code)).ok, false);
  const second = await grant();
  t.mock.timers.tick(60000);
  assert.equal((await redeem(second.code)).ok, false);
});

// #107 private removal, case 2. Same URL, same cookie, fresh request for another range.
// https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Range
test("an old private media URL serves no more ranges after Space removal", async (t) => {
  const { env, admin: orgAdmin, member: guest } = await pair();
  const room = await createSpace(env, orgAdmin, { name: "未发表", private: true });
  const change = { ...room, member: (await home(env, guest)).me.id };
  await membership(env, orgAdmin, { ...change, add: true });
  google(t);
  const { handle } = await stored(
    env,
    orgAdmin,
    "资料.txt",
    new TextEncoder().encode("hello"),
    room.id,
  );
  const { origin, cookie } = await exchange(env, guest);
  const url = `${origin}/m/${handle}`;
  const read = (range: string) =>
    worker.fetch(new Request(url, { headers: { cookie, range } }), env);
  const live = await read("bytes=0-1");
  assert.equal(live.status, 206);
  assert.equal(live.headers.get("Content-Range"), "bytes 0-1/5");
  assert.equal(await live.text(), "he");
  await membership(env, orgAdmin, { ...change, add: false });
  const denied = await read("bytes=2-4");
  assert.equal(denied.status, 404);
  assert.equal((await denied.arrayBuffer()).byteLength, 0);
  assert.equal(denied.headers.get("Cache-Control"), "private, no-store");
  assert.equal(denied.headers.get("Content-Range"), null);
});

// https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern
// https://www.rfc-editor.org/rfc/rfc8118#section-3
// #107. The protected origin must ignore names and alleged provider media types.
test("only recognized media can render inline and the application cookie grants no bytes", async (t) => {
  const { env, admin: orgAdmin } = await org();
  google(t);
  const { origin, cookie } = await exchange(env, orgAdmin);
  const photo = await stored(env, orgAdmin, "原图.bin", png);
  const text = new TextEncoder();
  const attack = await stored(env, orgAdmin, "图片.jpg", text.encode("<svg onload='alert(1)'/>"));
  const pdf = await stored(env, orgAdmin, "说明", text.encode("%PDF-1.7\n%%EOF"));
  const read = (id: string, suffix = "", credential = cookie) =>
    worker.fetch(
      new Request(`${origin}/m/${id}${suffix}`, { headers: { cookie: credential } }),
      env,
    );
  assert.equal((await read(photo.handle, "", `__Host-hq=${orgAdmin}`)).status, 401);
  const image = await read(photo.handle);
  assert.equal(image.headers.get("Content-Type"), "image/png");
  assert.match(image.headers.get("Content-Disposition") ?? "", /^inline/);
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), png);
  const saved = await read(photo.handle, "?download=1");
  assert.match(
    saved.headers.get("Content-Disposition") ?? "",
    /^attachment.*%E5%8E%9F%E5%9B%BE.bin/,
  );
  const denied = await read(attack.handle);
  assert.equal(denied.headers.get("Content-Type"), "application/octet-stream");
  assert.match(denied.headers.get("Content-Disposition") ?? "", /^attachment/);
  assert.equal(denied.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(denied.headers.get("Content-Security-Policy"), "sandbox; default-src 'none'");
  const document = await read(pdf.handle);
  assert.equal(document.headers.get("Content-Type"), "application/octet-stream");
  assert.match(document.headers.get("Content-Disposition") ?? "", /^attachment/);
  assert.equal(document.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(document.headers.get("Content-Security-Policy"), "sandbox; default-src 'none'");
  assert.equal((await read(pdf.handle, "?thumb=1")).status, 404);
  await app(env, orgAdmin).post("signOut", { all: false });
  assert.equal((await read(photo.handle)).status, 401);
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files#File.FIELDS.thumbnail_link
// Synthetic credentialed link. #107 requires an independently validated raster fallback.
test("a private thumbnail is proxied and unrecognized bytes fall back to a small raster original", async (t) => {
  const { env, admin: orgAdmin } = await org();
  const options: { thumbnail?: Uint8Array } = { thumbnail: png };
  google(t, options);
  const original = Uint8Array.from(
    Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
  );
  const { handle } = await stored(env, orgAdmin, "小图.gif", original);
  const { origin, cookie } = await exchange(env, orgAdmin);
  const read = () =>
    worker.fetch(new Request(`${origin}/m/${handle}?thumb=1`, { headers: { cookie } }), env);
  const preview = await read();
  assert.equal(preview.headers.get("Content-Type"), "image/png");
  assert.doesNotMatch(JSON.stringify([...preview.headers]), /googleapis|provider-|local-access/);
  assert.deepEqual(new Uint8Array(await preview.arrayBuffer()), png);
  const oversized = new Uint8Array(2 * 1024 * 1024 + 1);
  oversized.set(png);
  for (const invalid of [new TextEncoder().encode("<html>not an image</html>"), oversized]) {
    options.thumbnail = invalid;
    const fallback = await read();
    assert.equal(fallback.headers.get("Content-Type"), "image/gif");
    assert.deepEqual(new Uint8Array(await fallback.arrayBuffer()), original);
  }
});

// #107. The previous avatar remains readable until a replacement actually succeeds.
test("avatar replacement publishes only raster bytes and activation loss ends access", async (t) => {
  const { env, admin: orgAdmin, member: person } = await pair();
  google(t);
  const client = app(env, person);
  const peer = app(env, orgAdmin);
  const change = async (data: Uint8Array) => {
    const file = { ...upload("头像.png", data), kind: "avatar" };
    const response = await client.post("begin", file);
    assert.equal(response.ok, true);
    return client.put(file.id, `bytes 0-${data.length - 1}/${data.length}`, data);
  };
  const avatar = async () => {
    const people = await (await peer.post("directory", {})).json<
      { id: string; realName: string; avatar?: string }[]
    >();
    return people.find((row) => row.realName === "李澄");
  };
  assert.equal((await change(png)).ok, true);
  const first = await avatar();
  assert.ok(first?.avatar);
  const { origin, cookie } = await exchange(env, orgAdmin);
  const get = (id: string) =>
    worker.fetch(new Request(`${origin}/m/${id}`, { headers: { cookie } }), env);
  assert.equal((await change(new TextEncoder().encode("<svg/>"))).ok, false);
  assert.equal((await avatar())?.avatar, first.avatar);
  assert.equal((await get(first.avatar)).status, 200);
  assert.equal((await change(png)).ok, true);
  const second = await avatar();
  assert.ok(second?.avatar && second.avatar !== first.avatar);
  assert.equal((await get(first.avatar)).status, 404);
  assert.equal((await get(second.avatar)).headers.get("Content-Type"), "image/png");
  await peer.post("deactivate", { id: first.id });
  assert.equal((await get(second.avatar)).status, 404);
});
