import assert from "node:assert/strict";
import { test } from "node:test";
import { activity } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { deactivate, reactivate } from "../src/members.ts";
import { publish } from "../src/posts.ts";
import {
  archive,
  createSpace,
  dispose,
  editSpace,
  follow,
  leave,
  makePrivate,
  manager,
  membership,
  orphans,
  overview,
  selection,
} from "../src/spaces.ts";
import { erase, trash } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { bootstrap, colleague, login, noWrites, site } from "./site.ts";

// ADR 0008, 0010, 0017. Space names cannot reveal that another private Space exists.
test("ordinary Members create Spaces without exposing private names to Org Admins", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const closed = await createSpace(env, member, {
    name: "冬季预算",
    private: true,
    description: "新场地",
  });
  const inside = await overview(env, member, closed);
  assert.ok(inside.steward);
  const detailed = await home(env, member, { descriptions: true });
  assert.equal(detailed.spaces.find((space) => space.id === closed.id)?.description, "新场地");
  assert.doesNotMatch(JSON.stringify(await home(env, member)), /新场地/);
  const outside = await home(env, orgAdmin, { descriptions: true });
  assert.deepEqual(
    outside.spaces.map((s) => s.name),
    ["广场"],
  );
  assert.doesNotMatch(JSON.stringify(outside), /冬季预算|新场地/);
  for (const id of [closed.id, crypto.randomUUID()]) {
    await assert.rejects(overview(env, orgAdmin, { id }), { message: "此内容不可用", status: 404 });
  }
  const shared = await createSpace(env, orgAdmin, { name: "冬季预算" });
  const open = await overview(env, member, shared);
  assert.equal(open.private, false);
  assert.equal(open.steward, false);
  assert.equal(open.following, false);
  await assert.rejects(createSpace(env, member, { name: "冬季预算" }));
  await assert.rejects(createSpace(env, member, { name: "广场", private: true }));
});

// ADR 0017. Archive frees only the open name and freezes ordinary writes.
test("archives retain access and follows and require a free name on return", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const space = await createSpace(env, member, { name: "春展" });
  await follow(env, orgAdmin, { ...space, following: true });
  assert.equal((await overview(env, orgAdmin, space)).following, true);
  await assert.rejects(archive(env, orgAdmin, { ...space, archive: true }));
  await archive(env, member, { ...space, archive: true });
  await assert.rejects(follow(env, orgAdmin, { ...space, following: false }));
  await assert.rejects(
    editSpace(env, member, { ...(await overview(env, member, space)), name: "初稿" }),
  );
  await createSpace(env, orgAdmin, { name: "春展" });
  const newcomer = await colleague(setup, orgAdmin, "jia@example.org");
  assert.ok((await overview(env, newcomer, space)).archived);
  await assert.rejects(archive(env, member, { ...space, archive: false }), /同名/);
  await archive(env, member, { ...space, archive: false, name: "历届春展" });
  await editSpace(env, member, {
    ...(await overview(env, member, space)),
    name: "春展记录",
    description: "历届资料",
  });
  assert.equal((await overview(env, orgAdmin, space)).description, "历届资料");
  await follow(env, orgAdmin, { ...space, following: false });
  assert.equal((await overview(env, orgAdmin, space)).following, false);
  await assert.rejects(archive(env, orgAdmin, { id: "commons", archive: true }));
  await assert.rejects(follow(env, orgAdmin, { id: "commons", following: false }));
});

// #107 private removal, case 1. Membership loss removes discovery and activity.
test("a removed Member loses the Space and all private activity, including on re-entry", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const id = (await home(env, member)).me.id;
  const space = await createSpace(env, orgAdmin, { name: "审稿室", private: true });
  const change = { ...space, member: id };
  await membership(env, orgAdmin, { ...change, add: true });
  assert.ok((await home(env, member)).spaces.find((s) => s.id === space.id));
  const before = (await activity(env, member)).notices;
  assert.equal(before.length, 1);
  assert.equal(before[0].space, space.id);
  await membership(env, orgAdmin, { ...change, add: false });
  assert.deepEqual(
    (await home(env, member)).spaces.map((s) => s.name),
    ["广场"],
  );
  assert.doesNotMatch(
    JSON.stringify(await activity(env, member)),
    new RegExp(`${space.id}|审稿室`),
  );
  await membership(env, orgAdmin, { ...change, add: true });
  const again = (await activity(env, member)).notices;
  assert.equal(again.length, 1);
  assert.notEqual(again[0].id, before[0].id);
});

// #107 private removal, case 4. A failed append must leave access unchanged.
test("a failed external record protects private removal and voluntary departure", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const first = await bootstrap(env, messages);
  const other = await colleague(setup, first);
  const space = await createSpace(env, first, { name: "校对", private: true });
  const member = (await home(env, other)).me.id;
  await membership(env, first, { ...space, member, add: true });
  await assert.rejects(
    membership(noWrites(env), first, { ...space, member, add: false }),
    /稍后重试/,
  );
  assert.equal((await overview(env, other, space)).name, "校对");
  await assert.rejects(leave(noWrites(env), other, space), /稍后重试/);
  assert.equal((await overview(env, other, space)).name, "校对");
  await leave(env, other, space);
  await assert.rejects(overview(env, other, space), /此内容不可用/);
});

// ADR 0017. Voluntary handover is mandatory only in a populated private Space.
test("private stewardship requires handover while open manager loss preserves follows", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const creator = await colleague(setup, orgAdmin);
  const a = (await home(env, orgAdmin)).me.id;
  const c = (await home(env, creator)).me.id;
  const room = await createSpace(env, creator, { name: "校样", private: true });
  await membership(env, creator, { ...room, member: a, add: true });
  await assert.rejects(leave(env, creator, room), /负责人/);
  await assert.rejects(manager(env, creator, { ...room, member: c, appoint: false }), /负责人/);
  await manager(env, creator, { ...room, member: a, appoint: true });
  await leave(env, creator, room);
  assert.equal((await overview(env, orgAdmin, room)).steward, true);
  const shared = await createSpace(env, creator, { name: "排期" });
  await follow(env, creator, { ...shared, following: true });
  await manager(env, creator, { ...shared, member: c, appoint: false });
  assert.equal((await overview(env, orgAdmin, shared)).steward, true);
  const current = await overview(env, creator, shared);
  assert.equal(current.steward, false);
  assert.equal(current.following, true);
});

// ADR 0012, 0014 and 0016. The earliest remaining Member succeeds even in an archive.
test("deactivation promotes the earliest private Member and resets archived open follows", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const creator = await colleague(setup, orgAdmin);
  const earlier = await colleague(setup, orgAdmin, "lin@example.org");
  const id = (await home(env, creator)).me.id;
  const space = await createSpace(env, creator, { name: "归档校样", private: true });
  for (const token of [earlier, orgAdmin]) {
    await membership(env, creator, { ...space, member: (await home(env, token)).me.id, add: true });
  }
  const open = await createSpace(env, creator, { name: "排版" });
  await follow(env, creator, { ...open, following: true });
  await archive(env, creator, { ...open, archive: true });
  await archive(env, creator, { ...space, archive: true });
  await deactivate(env, orgAdmin, { id });
  assert.ok((await overview(env, earlier, space)).steward);
  assert.equal((await overview(env, orgAdmin, space)).steward, false);
  assert.match((await activity(env, earlier)).notices[0].text, /自动接任空间负责人/);
  await reactivate(env, orgAdmin, { id });
  const again = await login(setup, "li@example.org");
  await assert.rejects(overview(env, again, space));
  const prior = await overview(env, again, open);
  assert.equal(prior.following, false);
  assert.equal(prior.steward, false);
});

// #100. Private Spaces without Members have exactly four visible fields.
test("sole departure and deactivation orphan private Spaces for confirmed blind disposal", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const a = await createSpace(env, member, { name: "保密文件", private: true });
  const b = await createSpace(env, member, { name: "二期", private: true });
  await assert.rejects(leave(env, member, a));
  await leave(env, member, { ...a, confirm: true });
  await assert.rejects(overview(env, member, a));
  await assert.rejects(orphans(env, member));
  await deactivate(env, orgAdmin, { id: (await home(env, member)).me.id });
  const blind = await orphans(env, orgAdmin);
  assert.equal(blind.length, 2);
  for (const row of blind) {
    assert.deepEqual(Object.keys(row).sort(), ["bytes", "created", "id", "orphaned"]);
    assert.equal(row.bytes, 0);
    assert.ok(row.orphaned >= row.created);
  }
  await assert.rejects(overview(env, orgAdmin, b));
  await assert.rejects(dispose(env, orgAdmin, { ...a, blind: true, confirm: false }));
  await dispose(env, orgAdmin, { ...a, blind: true, confirm: true });
  assert.deepEqual(
    (await orphans(env, orgAdmin)).map((row) => row.id),
    [b.id],
  );
});

// ADR 0017. The fallback Org Admin gains no private access by converting.
test("a fallback steward converts an open Space with an explicit eligible roster", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const person = (await home(env, member)).me.id;
  const room = await createSpace(env, member, { name: "招标" });
  await follow(env, member, { ...room, following: true });
  await manager(env, member, { ...room, member: person, appoint: false });
  const initial = await selection(env, orgAdmin, room);
  assert.deepEqual(initial.selected, [person]);
  const changes = { ...room, members: [person], managers: [person], excluded: [] };
  await assert.rejects(makePrivate(env, orgAdmin, { ...changes, managers: [] }));
  await makePrivate(env, orgAdmin, changes);
  await assert.rejects(overview(env, orgAdmin, room), /此内容不可用/);
  assert.equal((await overview(env, member, room)).steward, true);
  await assert.rejects(selection(env, member, room));
  await assert.rejects(selection(env, orgAdmin, { id: "commons" }));
});

// ADR 0017. Count recoverable work. A newly excluded author requires another decision.
test("conversion recalculates the exact contributors on commit without exposing past erasure", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const writer = await colleague(setup, orgAdmin);
  const peer = await colleague(setup, orgAdmin, "later@example.org");
  const a = (await home(env, orgAdmin)).me.id;
  const w = (await home(env, writer)).me.id;
  const p = (await home(env, peer)).me.id;
  const room = await createSpace(env, orgAdmin, { name: "招生" });
  const post = await publish(env, writer, opening("计划", room.id));
  const receipt = await trash(env, writer, { id: post.post, kind: "post" });
  assert.deepEqual((await selection(env, orgAdmin, room)).selected.sort(), [a, w].sort());
  await erase(env, writer, {
    id: post.post,
    kind: "post",
    confirm: true,
    ...receipt,
    fromTrash: true,
  });
  assert.deepEqual((await selection(env, orgAdmin, room)).selected, [a]);
  const beginning = await publish(env, orgAdmin, opening("开会", room.id));
  await publish(env, peer, { ...opening("参加", room.id), post: beginning.post });
  const proposed = { ...room, managers: [a], members: [a], excluded: [] };
  const result = await makePrivate(env, orgAdmin, proposed);
  assert.deepEqual(result, { excluded: [p] });
  assert.equal((await overview(env, peer, room)).private, false);
  await makePrivate(env, orgAdmin, { ...proposed, excluded: [p] });
  await assert.rejects(overview(env, peer, room));
});

// #107: retain the first rename even when another Space Manager updates an older form.
test("a stale Space description cannot overwrite a peer's new name", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const creator = await bootstrap(env, messages);
  const other = await colleague(setup, creator);
  const room = await createSpace(env, creator, { name: "春季项目" });
  await manager(env, creator, { ...room, member: (await home(env, other)).me.id, appoint: true });
  const old = await overview(env, other, room);
  await editSpace(env, creator, { ...(await overview(env, creator, room)), name: "春季联展" });
  await assert.rejects(editSpace(env, other, { ...old, description: "已定稿" }), /已更新/);
  const after = await overview(env, other, room);
  assert.equal(after.name, "春季联展");
  assert.equal(after.description, "");
});
