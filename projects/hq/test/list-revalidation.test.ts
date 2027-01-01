import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import worker from "../src/index.ts";
import { forceSignOut } from "../src/members.ts";
import { publish } from "../src/posts.ts";
import { scopeDigest } from "../src/recognition.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { opening } from "./post-data.ts";
import { pair, type Site } from "./site.ts";

async function listing(env: Site["env"], token: string, name: string, input: object) {
  const { me, spaces } = await home(env, token);
  const scope = scopeDigest(me, spaces);
  return (previous?: string) =>
    worker.fetch(
      new Request(`${env.ORIGIN}/api/${name}`, {
        method: "POST",
        headers: {
          origin: env.ORIGIN,
          cookie: `__Host-hq=${token}`,
          "Content-Type": "application/json",
          "X-HQ-Scope": scope,
          ...(previous && { "X-HQ-List": previous }),
        },
        body: JSON.stringify(input),
      }),
      env,
    );
}

async function digest(response: Response) {
  assert.equal(response.status, 200);
  return createHash("sha256")
    .update(await response.text())
    .digest("hex");
}

test("an unchanged directory carries the new unread count and revision", async () => {
  const { env, member, admin } = await pair();
  const read = await listing(env, member, "directory", {});
  const first = await read();
  const previous = await digest(first);
  assert.equal(first.headers.get("X-HQ-Unread"), "0");

  await publish(env, admin, opening("临时调整出发时间"));
  const same = await read(previous);
  assert.equal(same.status, 204);
  assert.equal(await same.text(), "");
  assert.equal(same.headers.get("X-HQ-List"), "match");
  assert.equal(same.headers.get("Cache-Control"), "private, no-store");
  assert.equal(same.headers.get("X-HQ-Scope"), "match");
  assert.equal(same.headers.get("X-HQ-Unread"), "1");
  assert.ok(Number(same.headers.get("X-HQ-Rev")) > Number(first.headers.get("X-HQ-Rev")));
});

test("a matching digest cannot bypass scope changes, revocation or sign-out", async () => {
  const { env, member, admin } = await pair();
  const { me } = await home(env, member);
  const room = await createSpace(env, admin, { name: "排练", private: true });
  const access = { id: room.id, member: me.id };
  await membership(env, admin, { ...access, add: true });
  await publish(env, admin, opening("秘密演出", room.id));
  const read = await listing(env, member, "posts", { space: room.id });
  const previous = await digest(await read());

  await createSpace(env, admin, { name: "公开招募", private: false });
  const changed = await read(previous);
  assert.equal(changed.status, 200);
  assert.equal(changed.headers.get("X-HQ-Scope"), "changed");
  assert.match(await changed.text(), /秘密演出/);

  await membership(env, admin, { ...access, add: false });
  const denied = await read(previous);
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get("X-HQ-Scope"), "changed");
  assert.doesNotMatch(await denied.text(), /秘密演出/);

  await forceSignOut(env, admin, { id: me.id });
  assert.equal((await read(previous)).status, 401);
});
