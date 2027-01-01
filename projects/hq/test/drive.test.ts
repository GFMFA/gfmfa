import assert from "node:assert/strict";
import { test } from "node:test";
import { activity } from "../src/activity.ts";
import { home } from "../src/admission.ts";
import { copy, copyPlan } from "../src/copy.ts";
import { drive, folder, organize } from "../src/drive.ts";
import worker from "../src/index.ts";
import { lock, publish } from "../src/posts.ts";
import {
  archive,
  createSpace,
  leave,
  makePrivate,
  membership,
  orphans,
  overview,
  selection,
} from "../src/spaces.ts";
import { begin, chunk } from "../src/transfer.ts";
import { bin, erase, eraseItem, restore, trashItem } from "../src/trash.ts";
import { attachmentBlock, opening } from "./post-data.ts";
import { google, png, sendUpload, stored, upload } from "./provider.ts";
import { bootstrap, colleague, login, observeBatches, org, pair, site } from "./site.ts";

// ADR 0013 and #107. Physical provider availability is irrelevant to Folder organization.
test("contributors organize a Drive without cycles, cross-Space moves or overwrites", async () => {
  const { env, admin: first, member: second } = await pair();
  const { id: space } = await createSpace(env, first, { name: "资料室" });
  const a = await folder(env, first, { space, name: "备选" });
  const b = await folder(env, second, { space, name: "正片", parent: a.id });
  const rename = await organize(env, first, {
    id: b.id,
    name: "定稿",
    parent: a.id,
    version: b.version,
  });
  assert.equal(rename.id, b.id);
  const inside = await drive(env, second, { space, parent: b.id });
  assert.deepEqual(
    inside.path.map((item) => item.name),
    ["备选", "定稿"],
  );
  await assert.rejects(
    organize(env, first, { id: b.id, version: b.version, parent: a.id, name: "旧标题" }),
    /更新/,
  );
  await assert.rejects(
    organize(env, second, { id: a.id, version: a.version, parent: b.id, name: "备选" }),
    /子文件夹/,
  );
  const elsewhere = await folder(env, second, { space: "commons", name: "跨区" });
  await assert.rejects(
    organize(env, first, { id: b.id, version: rename.version, parent: elsewhere.id, name: "异地" }),
  );
  const atRoot = { id: b.id, version: rename.version };
  await assert.rejects(organize(env, first, { ...atRoot, name: "备选" }), /备选（2）/);
  const moved = await organize(env, first, { ...atRoot, name: "精选" });
  assert.equal(moved.id, b.id);
  assert.deepEqual((await drive(env, first, { space, parent: a.id })).items, []);
  assert.deepEqual(
    (await drive(env, second, { space })).items.map((item) => item.name).sort(),
    ["备选", "精选"].sort(),
  );
});

test("concurrent Folder creations keep one item and suggest the first free name in its parent", async () => {
  const { env, admin, member } = await pair();
  const space = "commons";
  const suggestedName = "原样🌿.副本（2）.md";
  const parent = await folder(env, admin, { space, name: suggestedName });
  const target = { space, parent: parent.id, name: "原样🌿.副本.md" };
  const attempts = await Promise.allSettled([
    folder(env, admin, target),
    folder(env, member, target),
  ]);
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
  const conflict = attempts.find((r) => r.status === "rejected");
  assert.equal(conflict?.reason.status, 409);
  assert.equal(conflict?.reason.suggestedName, suggestedName);
  const { items } = await drive(env, member, target);
  assert.deepEqual(
    items.map((item) => item.name),
    [target.name],
  );
});

test("a rename excludes itself and a restored Folder competes only with live siblings", async () => {
  const { env, admin } = await org();
  const space = "commons";
  const input = { space, name: ".底稿" };
  await folder(env, admin, input);
  const second = await folder(env, admin, { space, name: ".底稿（2）" });
  const same = await organize(env, admin, second);
  assert.equal(same.id, second.id);
  await assert.rejects(organize(env, admin, { ...same, name: input.name }), {
    status: 409,
    suggestedName: second.name,
  });
  const removed = await trashItem(env, admin, same);
  await assert.rejects(folder(env, admin, input), { status: 409, suggestedName: second.name });
  await folder(env, admin, { space, name: second.name });
  await assert.rejects(restore(env, admin, { ...removed, id: same.id }), {
    status: 409,
    suggestedName: ".底稿（2）（2）",
  });
});

// #100. Independently removed children still participate in the authority check.
test("recursive Folder Trash checks every creator and preserves earlier removals", async () => {
  const setup = await pair();
  const { env, admin: orgAdmin, member: writer } = setup;
  const other = await colleague(setup, orgAdmin, "other@example.org");
  const root = await folder(env, writer, { space: "commons", name: "底稿" });
  const a = await folder(env, writer, { space: "commons", parent: root.id, name: "成果" });
  const b = await folder(env, writer, { space: "commons", parent: a.id, name: "文字" });
  const c = await folder(env, other, { space: "commons", parent: b.id, name: "附件" });
  const childRemoval = await trashItem(env, other, { id: c.id, version: c.version });
  const [earlier] = await bin(env, other, { space: "commons" });
  await assert.rejects(trashItem(env, writer, { id: root.id, version: root.version }));
  assert.equal((await drive(env, other, { space: "commons" })).items[0].name, "底稿");
  const rootRemoval = await trashItem(env, orgAdmin, {
    id: root.id,
    version: root.version,
    reason: "旧稿",
  });
  assert.deepEqual((await drive(env, writer, { space: "commons" })).items, []);
  await assert.rejects(drive(env, orgAdmin, { space: "commons", parent: b.id }));
  await assert.rejects(restore(env, writer, { ...rootRemoval, id: root.id }));
  await assert.rejects(restore(env, other, { ...childRemoval, id: c.id }), /上级/);
  const notes = (await activity(env, writer)).notices;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].reason, "旧稿");
  await restore(env, orgAdmin, { ...rootRemoval, id: root.id });
  assert.deepEqual((await drive(env, writer, { space: "commons", parent: b.id })).items, []);
  assert.equal((await bin(env, other, { space: "commons" }))[0].expires, earlier.expires);
  await restore(env, other, { ...childRemoval, id: c.id });
  assert.equal(
    (await drive(env, writer, { space: "commons", parent: b.id })).items[0].name,
    "附件",
  );
});

// The first batch reads the Space. Interleave another Member's write just before commit.
test("Folder Trash rechecks authority when another Member adds a child before commit", async () => {
  const { env, admin, member } = await pair();
  const space = "commons";
  const root = await folder(env, member, { space, name: "底稿" });
  const race = observeBatches(env, {
    before: { 2: () => folder(env, admin, { space, parent: root.id, name: "新增" }) },
  });
  await assert.rejects(trashItem(race, member, root), { status: 403 });
  assert.deepEqual(await bin(env, admin, { space }), []);
  const { items } = await drive(env, member, { space, parent: root.id });
  assert.deepEqual(
    items.map((item) => [item.name, item.version]),
    [["新增", 1]],
  );
});

test("a concurrent second removal cannot be undone by an in-flight Folder restore", async () => {
  const { env, admin, member } = await pair();
  const space = "commons";
  const root = await folder(env, admin, { space, name: "底稿" });
  const previous = { id: root.id, ...(await trashItem(env, admin, root)) };
  const race = observeBatches(env, {
    before: {
      2: async () => {
        await restore(env, admin, previous);
        await folder(env, member, { space, parent: root.id, name: "新增" });
        const [current] = (await drive(env, admin, { space })).items;
        await trashItem(env, admin, current);
      },
    },
  });
  await assert.rejects(restore(race, admin, previous), /已变化/);
  assert.deepEqual((await drive(env, admin, { space })).items, []);
  const [latest] = await bin(env, admin, { space });
  assert.notEqual(latest.removal, previous.removal);
  assert.equal(latest.steward, true);
  await restore(env, admin, latest);
  const { items } = await drive(env, member, { space, parent: root.id });
  assert.deepEqual(
    items.map((item) => [item.name, item.version]),
    [["新增", 3]],
  );
});

test("failed Folder Trash and restore leave the tree and removal receipt intact", async () => {
  const { env, admin } = await org();
  const space = "commons";
  const root = await folder(env, admin, { space, name: "底稿" });
  const child = await folder(env, admin, { space, parent: root.id, name: "子项" });
  const failCommit = async (action: () => Promise<unknown>) => {
    await env.DB.prepare(
      `CREATE TRIGGER fail_commit BEFORE UPDATE OF drive_version ON spaces
       BEGIN SELECT RAISE(ABORT, 'failed Drive revision'); END`,
    ).run();
    await assert.rejects(action, /failed Drive revision/);
    await env.DB.prepare("DROP TRIGGER fail_commit").run();
  };
  const childVersion = async () =>
    (await drive(env, admin, { space, parent: root.id })).items[0].version;
  await failCommit(() => trashItem(env, admin, root));
  assert.deepEqual(await bin(env, admin, { space }), []);
  assert.equal(await childVersion(), child.version);
  const receipt = await trashItem(env, admin, root);
  const undo = () => restore(env, admin, { id: root.id, ...receipt });
  await failCommit(undo);
  assert.deepEqual((await drive(env, admin, { space })).items, []);
  assert.equal((await bin(env, admin, { space }))[0].removal, receipt.removal);
  await undo();
  assert.equal(await childVersion(), child.version + 2);
});

// ADR 0018. A parent's creator cannot undermine steward priority over a child.
test("permanent Folder removal respects steward priority and scrubs the complete subtree", async () => {
  const { env, admin: lead, member: writer } = await pair();
  const root = await folder(env, writer, { space: "commons", name: "修订" });
  const child = await folder(env, writer, { space: "commons", parent: root.id, name: "底稿" });
  const receipt = await trashItem(env, lead, {
    id: child.id,
    version: child.version,
    reason: "重复目录",
  });
  const target = { id: root.id, version: root.version, fromTrash: false, confirm: true };
  await assert.rejects(eraseItem(env, writer, target));
  await assert.rejects(trashItem(env, writer, target));
  await assert.rejects(
    eraseItem(env, writer, { ...target, id: child.id, ...receipt, fromTrash: true }),
  );
  await assert.rejects(eraseItem(env, lead, { ...target, confirm: false }));
  await eraseItem(env, lead, target);
  assert.deepEqual(await bin(env, lead, { space: "commons" }), []);
  await assert.rejects(restore(env, lead, { ...receipt, id: child.id }));
  const notices = (await activity(env, writer)).notices;
  assert.equal(notices.filter((n) => n.kind === "purge").length, 1);
  assert.doesNotMatch(JSON.stringify(notices), /重复目录|底稿|修订/);
});

// #107. Even an empty Folder qualifies its creator for the exclusion warning.
test("an empty Folder contributes to private conversion until permanently erased", async () => {
  const { env, admin: orgAdmin, member: writer } = await pair();
  const actor = (await home(env, orgAdmin)).me.id;
  const creator = (await home(env, writer)).me.id;
  const room = await createSpace(env, orgAdmin, { name: "展台" });
  const empty = await folder(env, writer, { space: room.id, name: "点位" });
  assert.ok((await selection(env, orgAdmin, room)).selected.includes(creator));
  const proposal = { ...room, managers: [actor], members: [actor], excluded: [] };
  assert.deepEqual(await makePrivate(env, orgAdmin, proposal), { excluded: [creator] });
  const receipt = await trashItem(env, writer, { id: empty.id, version: empty.version });
  assert.deepEqual(await makePrivate(env, orgAdmin, proposal), { excluded: [creator] });
  await eraseItem(env, writer, { id: empty.id, ...receipt, fromTrash: true, confirm: true });
  assert.deepEqual((await selection(env, orgAdmin, room)).selected, [actor]);
});

// #107. Expiry is a background responsibility even after archival.
test("scheduled Folder expiry scrubs previous reasons without resetting the clock", async (t) => {
  const setup = await site();
  const { env, messages } = setup;
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 2, 1, 12) });
  const orgAdmin = await bootstrap(env, messages);
  const member = await colleague(setup, orgAdmin);
  const room = await createSpace(env, orgAdmin, { name: "回顾" });
  const item = await folder(env, member, { space: room.id, name: "旧稿" });
  await trashItem(env, orgAdmin, { id: item.id, version: item.version, reason: "请检查重复项目" });
  await archive(env, orgAdmin, { ...room, archive: true });
  t.mock.timers.tick(30 * 86400000 - 900000);
  await worker.scheduled({ scheduledTime: Date.now() }, env);
  assert.match(JSON.stringify(await activity(env, member)), /重复项目/);
  t.mock.timers.tick(900000);
  await worker.scheduled({ scheduledTime: Date.now() }, env);
  const again = await login(setup, "li@example.org");
  assert.doesNotMatch(JSON.stringify(await activity(env, again)), /重复项目/);
});

// ADR 0013. An archived private source can be copied explicitly. The copy is independent.
test("a confirmed copy survives erasure of its archived source and creates just one File", async (t) => {
  const { env, admin: owner, member: copier } = await pair();
  const peer = (await home(env, copier)).me.id;
  const source = await createSpace(env, owner, { name: "私密草图", private: true });
  await membership(env, owner, { ...source, member: peer, add: true });
  const pressure = { full: false };
  google(t, pressure);
  const original = await stored(env, owner, "作品.png", png, source.id);
  await archive(env, owner, { ...source, archive: true });
  pressure.full = true;
  const path = { space: "commons", handle: original.handle };
  const operation = crypto.randomUUID();
  const proposal = await copyPlan(env, copier, path);
  assert.equal(proposal.name, "作品.png");
  assert.equal(proposal.destination, "广场");
  assert.equal(proposal.wider, true);
  await assert.rejects(
    copy(env, copier, {
      ...path,
      operation,
      name: "副本.png",
      audience: proposal.audience,
      confirmed: false,
    }),
  );
  const selected = {
    ...path,
    operation,
    name: "副本.png",
    audience: proposal.audience,
    confirmed: true,
  };
  const created = await copy(env, copier, selected);
  assert.equal((await copy(env, copier, selected)).id, created.id);
  await archive(env, owner, { ...source, archive: false });
  await eraseItem(env, owner, { id: original.file, version: 1, fromTrash: false, confirm: true });
  await assert.rejects(copy(env, copier, { ...selected, operation: crypto.randomUUID() }));
  const result = await drive(env, copier, { space: "commons" });
  assert.deepEqual(
    result.items.map((item) => [item.id, item.name, item.creator]),
    [[created.id, "副本.png", peer]],
  );
  assert.notEqual(result.items[0].handle, original.handle);
});

// #107. Two five-byte logical Files may share one original. Authority gates every usage figure.
test("only stewards see logical bytes, including copies and recoverable Files", async (t) => {
  const setup = await pair();
  const { env, admin: orgAdmin, member: writer } = setup;
  const room = await createSpace(env, writer, { name: "图集", private: true });
  const reader = await colleague(setup, orgAdmin, "reader@example.org");
  const member = (await home(env, reader)).me.id;
  await membership(env, writer, { ...room, member, add: true });
  const mentionReads = async () => {
    let rows = 0;
    const DB = new Proxy(env.DB, {
      get(db, key, receiver) {
        if (key !== "batch") return Reflect.get(db, key, receiver);
        return async (statements: D1PreparedStatement[]) => {
          const results = await db.batch(statements);
          for (const result of results) rows += result.meta.rows_read;
          return results;
        };
      },
    });
    await overview({ ...env, DB }, writer, { ...room, usage: false });
    assert.ok(rows > 0);
    return rows;
  };
  const empty = await mentionReads();
  google(t);
  const file = await stored(env, writer, "清单", new TextEncoder().encode("hello"), room.id);
  const dest = { space: room.id, handle: file.handle };
  const preview = await copyPlan(env, reader, dest);
  assert.equal(preview.wider, false);
  const operation = crypto.randomUUID();
  const copied = await copy(env, reader, {
    ...dest,
    name: "副本",
    audience: preview.audience,
    confirmed: false,
    operation,
  });
  assert.equal(await mentionReads(), empty);
  assert.equal((await overview(env, writer, room)).bytes, 10);
  assert.equal((await overview(env, reader, room)).bytes, undefined);
  await assert.rejects(overview(env, orgAdmin, room));
  const receipt = await trashItem(env, reader, { id: copied.id, version: 1 });
  assert.equal((await overview(env, writer, room)).bytes, 10);
  await eraseItem(env, reader, { id: copied.id, ...receipt, fromTrash: true, confirm: true });
  assert.equal((await overview(env, writer, room)).bytes, 5);
  await membership(env, writer, { ...room, member, add: false });
  await leave(env, writer, { ...room, confirm: true });
  assert.equal((await orphans(env, orgAdmin))[0].bytes, 5);
});

// #96. A logical copy of an Attachment stays independent even after deleting a locked Post.
test("copying a locked attachment and erasing its Post releases only the original", async (t) => {
  const { env, admin: writer } = await org();
  google(t);
  const file = await sendUpload(env, writer, "纸样.png", png, { kind: "attachment" });
  const head = await publish(env, writer, {
    ...opening(""),
    blocks: [attachmentBlock(file.handle)],
  });
  await lock(env, writer, { id: head.post, locked: true });
  const source = { space: "commons", handle: file.handle };
  const plan = await copyPlan(env, writer, source);
  const result = await copy(env, writer, {
    ...source,
    operation: crypto.randomUUID(),
    name: plan.name,
    audience: plan.audience,
    confirmed: false,
  });
  const usage = async () => (await overview(env, writer, { id: "commons" })).bytes;
  assert.equal(await usage(), 2 * png.length);
  await erase(env, writer, { id: head.post, kind: "post", fromTrash: false, confirm: true });
  assert.equal(await usage(), png.length);
  await assert.rejects(copyPlan(env, writer, source));
  assert.equal((await drive(env, writer, { space: "commons" })).items[0].id, result.id);
});

// #107. Reauthorize the Post, not just its Space, before accepting a reply attachment.
test("a locked Post prevents attachment chunks and new transfers until unlocked", async (t) => {
  const { env, admin: writer } = await org();
  google(t);
  const { post } = await publish(env, writer, opening("待确认"));
  const input = { ...upload("图样.png", png), kind: "attachment" as const, post };
  await begin(env, writer, input);
  const send = () =>
    chunk(
      env,
      writer,
      input.id,
      new Request(`${env.ORIGIN}/upload/${input.id}`, {
        method: "PUT",
        headers: { "Content-Range": "bytes 0-67/68" },
        body: png,
      }),
    );
  await lock(env, writer, { id: post, locked: true });
  await assert.rejects(send(), /锁定/);
  await assert.rejects(begin(env, writer, { ...input, id: crypto.randomUUID() }), /锁定/);
  await lock(env, writer, { id: post, locked: false });
  assert.ok((await send()).handle);
});

test("releasing a handle clears its File reference without scanning unrelated Drive items", async (t) => {
  const { env, admin } = await org();
  google(t);
  const file = await stored(env, admin, "草图.png", png);
  const kept = await stored(env, admin, "成品.png", png);
  await env.DB.prepare(
    `WITH RECURSIVE siblings(i) AS (
       SELECT 1 UNION ALL SELECT i + 1 FROM siblings WHERE i < 256
     )
     INSERT INTO drive_items(id, space_id, kind, name, creator_id, created_at)
     SELECT 'folder-' || i, space_id, 'folder', '资料-' || i, creator_id, created_at
     FROM siblings CROSS JOIN drive_items WHERE drive_items.id = ?`,
  )
    .bind(file.file)
    .run();

  const { meta } = await env.DB.prepare("DELETE FROM handles WHERE id = ?").bind(file.handle).run();
  const handle = (id: string) =>
    env.DB.prepare("SELECT handle_id FROM drive_items WHERE id = ?").bind(id).first();
  assert.deepEqual(await handle(file.file), { handle_id: null });
  assert.deepEqual(await handle(kept.file), { handle_id: kept.handle });
  assert.ok(meta.rows_read < 256, `Handle release read ${meta.rows_read} rows`);
});

// #107. The source remains readable. Its old copy request has already taken effect.
test("a late copy retry cannot recreate a purged File", async (t) => {
  const { env, admin: owner } = await org();
  google(t);
  const original = await stored(env, owner, "展架.png", png);
  const destination = { space: "commons", handle: original.handle };
  const plan = await copyPlan(env, owner, destination);
  const request = {
    ...destination,
    operation: crypto.randomUUID(),
    audience: plan.audience,
    confirmed: false,
    name: "展架副本.png",
  };
  const created = await copy(env, owner, request);
  await eraseItem(env, owner, { id: created.id, version: 1, fromTrash: false, confirm: true });
  await assert.rejects(copy(env, owner, request));
  assert.deepEqual(
    (await drive(env, owner, { space: "commons" })).items.map((row) => row.id),
    [original.file],
  );
});

// #107: the second removal may have new descendants despite sharing the same Folder ID and time.
test("an old Trash confirmation cannot destroy a newer removal of the same Folder", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 2) });
  const { env, admin: owner } = await org();
  const space = "commons";
  const a = await folder(env, owner, { name: "旧稿", space });
  await trashItem(env, owner, a);
  const [previous] = await bin(env, owner, { space });
  await restore(env, owner, previous);
  const [live] = (await drive(env, owner, { space })).items;
  const current = await organize(env, owner, { ...live, name: "留档" });
  await folder(env, owner, { name: "最终版", space, parent: current.id });
  await trashItem(env, owner, current);
  await assert.rejects(
    eraseItem(env, owner, { ...previous, fromTrash: true, confirm: true }),
    /已变化/,
  );
  const [latest] = await bin(env, owner, { space });
  await restore(env, owner, latest);
  const kept = await drive(env, owner, { space, parent: a.id });
  assert.deepEqual(
    kept.items.map((row) => row.name),
    ["最终版"],
  );
});
