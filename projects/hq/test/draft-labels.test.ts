import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import { editProfile } from "../src/directory.ts";
import { deactivate } from "../src/members.ts";
import { publish } from "../src/posts.ts";
import { createSpace, membership } from "../src/spaces.ts";
import { erase, trash } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { app } from "./provider.ts";
import { pair } from "./site.ts";

// ADR 0016. An unsent mention follows the active Member without copying their profile.
test("draft labels return only requested active names and follow corrections", async () => {
  const { env, admin, member } = await pair();
  const { me } = await home(env, member);
  const request = { members: [me.id, me.id, crypto.randomUUID()] };
  const read = async () => (await app(env, admin).post("draftLabels", request)).json();
  assert.deepEqual(await read(), { names: { [me.id]: me.realName }, numbers: {} });
  await editProfile(env, member, {
    displayName: "小澄",
    profileVersion: me.profileVersion,
    bio: "简介",
    contacts: "私有联系方式",
  });
  assert.deepEqual(await read(), { names: { [me.id]: "小澄" }, numbers: {} });
  await deactivate(env, admin, { id: me.id });
  assert.deepEqual(await read(), { names: {}, numbers: {} });
  assert.equal((await app(env, member).post("draftLabels", request)).status, 401);
});

// ADR 0010 and 0018. Even a known anchor cannot disclose an inaccessible Entry.
test("draft citations require the live Post and only resolve earlier live Entries in it", async () => {
  const { env, admin, member } = await pair();
  const room = await createSpace(env, member, { name: "打样", private: true });
  const head = await publish(env, member, opening("仅供校对", room.id));
  const reply = (text: string) =>
    publish(env, member, { ...opening(text, room.id), post: head.post });
  const keep = await reply("保留");
  const removed = await reply("回收");
  const purged = await reply("删除");
  const edited = await reply("修改中");
  const other = await publish(env, member, opening("另一帖", room.id));
  await trash(env, member, { kind: "entry", id: removed.entry });
  await erase(env, member, { kind: "entry", id: purged.entry, confirm: true, fromTrash: false });
  const { me } = await home(env, admin);
  const access = { id: room.id, member: me.id };
  const citations = {
    id: head.post,
    before: edited.seq,
    entries: [keep.entry, edited.entry, removed.entry, purged.entry, other.entry],
  };
  const read = (members: string[] = []) =>
    app(env, admin).post("draftLabels", { members, citations });
  assert.equal((await read([me.id])).status, 404);
  await membership(env, member, { ...access, add: true });
  const numbers = { [keep.entry]: keep.seq };
  assert.deepEqual(await (await read()).json(), { names: {}, numbers });
  assert.deepEqual(await (await read([me.id])).json(), {
    names: { [me.id]: me.realName },
    numbers,
  });
  await membership(env, member, { ...access, add: false });
  assert.equal((await read()).status, 404);
  await trash(env, member, { kind: "post", id: head.post });
  assert.equal(
    (await app(env, member).post("draftLabels", { members: [], citations })).status,
    404,
  );
});
