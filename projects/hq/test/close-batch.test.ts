import assert from "node:assert/strict";
import { test } from "node:test";
import { collect } from "../src/collection.ts";
import { createSpace } from "../src/spaces.ts";
import { begin, closeBatch, pending, resume } from "../src/transfer.ts";
import { app, google, upload } from "./provider.ts";
import { org, pair } from "./site.ts";

test("closing a batch preserves Files finished or registered during the close", async (t) => {
  const { env, admin } = await org();
  google(t);
  const bytes = new TextEncoder().encode("hello");
  const file = upload("完成.txt", bytes);
  const { batch, space } = file;
  const late = { ...upload("刚登记.txt", bytes), batch };
  await begin(env, admin, file);
  await begin(env, admin, { ...upload("取消.txt", bytes), batch });

  let batches = 0;
  let completed: string | undefined;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          // Interleave both changes after Space access and before the close commits.
          if (++batches === 2) {
            const result = await app(env, admin).put(file.id, "bytes 0-4/5", bytes);
            completed = (await result.json<{ file: string }>()).file;
            assert.ok(completed);
            await begin(env, admin, late);
          }
          return db.batch(statements);
        };
      return Reflect.get(db, key);
    },
  });

  await closeBatch({ ...env, DB }, admin, { space, batch });
  assert.ok(completed);
  assert.equal((await resume(env, admin, file)).file, completed);
  assert.deepEqual(
    (await pending(env, admin, { space })).map((row) => row.id),
    [late.id],
  );
});

test("closing twice releases only this Member's unfinished Files in this Space and batch", async (t) => {
  const { env, admin, member } = await pair();
  const { objects } = google(t, { lost: true });
  const other = await createSpace(env, admin, { name: "计划" });
  const bytes = new TextEncoder().encode("hello");
  const file = upload("放弃.txt", bytes);
  const { batch, space } = file;
  const later = upload("下批.txt", bytes);
  const peer = { ...upload("他人.txt", bytes), batch };
  const elsewhere = { ...upload("别处.txt", bytes, other.id), batch };
  const attachment = { ...upload("附件.txt", bytes), batch, kind: "attachment" as const };
  await begin(env, admin, file);
  await begin(env, admin, later);
  await begin(env, member, peer);
  await begin(env, admin, elsewhere);
  await begin(env, admin, attachment);

  const client = app(env, admin);
  assert.equal((await client.put(file.id, "bytes 0-4/5", bytes)).status, 503);
  assert.equal(objects.size, 1);
  await closeBatch(env, admin, { space, batch });
  await closeBatch(env, admin, { space, batch });
  await collect(env, Date.now());
  assert.equal(objects.size, 0);

  const ids = async (token: string, space: string) =>
    (await pending(env, token, { space })).map((row) => row.id);
  assert.deepEqual(await ids(admin, space), [later.id]);
  assert.deepEqual(await ids(member, space), [peer.id]);
  assert.deepEqual(await ids(admin, other.id), [elsewhere.id]);
  assert.equal((await resume(env, admin, attachment)).id, attachment.id);
});
