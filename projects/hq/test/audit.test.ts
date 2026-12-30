import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import { invite, revoke } from "../src/invitations.ts";
import { correctName, deactivate, forceSignOut, reactivate, setOrgAdmin } from "../src/members.ts";
import { audit } from "../src/operations/control.ts";
import { lock, pin, publish } from "../src/posts.ts";
import {
  archive,
  createSpace,
  dispose,
  editSpace,
  leave,
  makePrivate,
  manager,
  membership,
} from "../src/spaces.ts";
import { erase, restore, trash } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { colleague, login, org } from "./site.ts";

// #101 event inventory: Organization audit survives Space disposal while Space audit is removed.
test("governance audit records Organization and Space events and drops disposed Space traces", async () => {
  const setup = await org();
  const { env, admin } = setup;
  const member = await colleague(setup, admin, "lin@example.org", "林青");
  const adminId = (await home(env, admin)).me.id;
  const memberId = (await home(env, member)).me.id;

  const inv = await invite(env, admin, { note: "机密备注" });
  await revoke(env, admin, inv.id);
  await correctName(env, admin, { id: memberId, realName: "林清" });
  await setOrgAdmin(env, admin, { id: memberId, orgAdmin: true });
  await setOrgAdmin(env, admin, { id: memberId, orgAdmin: false });
  await forceSignOut(env, admin, { id: memberId });
  const freshMember = await login(setup, "lin@example.org");

  const open = await createSpace(env, admin, { name: "公共项目", private: false });
  await editSpace(env, admin, { id: open.id, name: "公共项目二", description: "描述", version: 1 });
  await manager(env, admin, { id: open.id, member: memberId, appoint: true });
  const p = await publish(env, freshMember, opening("讨论", open.id));
  await pin(env, admin, { id: p.post, pinned: true });
  await lock(env, admin, { id: p.post, locked: true, reason: "暂停" });
  const t = await trash(env, admin, { id: p.post, kind: "post", reason: "整理" });
  await restore(env, admin, { id: p.post, ...t });
  await erase(env, admin, { id: p.post, kind: "post", confirm: true, fromTrash: false });
  await makePrivate(env, admin, {
    id: open.id,
    members: [adminId, memberId],
    managers: [adminId, memberId],
    excluded: [],
  });
  await membership(env, admin, { id: open.id, member: memberId, add: false });
  await leave(env, admin, { id: open.id, confirm: true });

  const beforeDispose = await audit(env, 0);
  const actions = new Set(beforeDispose.map((a) => a.action));
  for (const expected of [
    "admit",
    "promote",
    "invite",
    "revoke",
    "correct-name",
    "demote",
    "force-sign-out",
    "create",
    "edit-space",
    "appoint",
    "pin",
    "lock",
    "trash",
    "restore",
    "purge",
    "make-private",
    "remove",
    "leave",
    "orphan",
  ]) {
    assert.ok(actions.has(expected), `Expected audit action "${expected}"`);
  }
  assert.doesNotMatch(JSON.stringify(beforeDispose), /机密备注|林清|公共项目/);

  const cursor = beforeDispose.at(-1)?.revision ?? 0;
  await dispose(env, admin, { id: open.id, blind: true, confirm: true });
  const afterDispose = await audit(env, 0);
  assert.ok(!afterDispose.some((row) => row.space === open.id));
  assert.ok(afterDispose.some((row) => row.action === "dispose-orphan" && row.target === open.id));

  const incremental = await audit(env, cursor);
  assert.deepEqual(
    incremental.map((r) => r.action),
    ["dispose-orphan"],
  );

  // Deactivate and reactivate recorded at Organization scope
  await deactivate(env, admin, { id: memberId });
  await reactivate(env, admin, { id: memberId });
  const tail = await audit(env, incremental.at(-1)?.revision ?? 0);
  assert.deepEqual(
    tail.map((r) => r.action),
    ["deactivate", "reactivate"],
  );

  const open2 = await createSpace(env, admin, { name: "开放待删", private: false });
  await archive(env, admin, { id: open2.id, archive: true });
  await dispose(env, admin, { id: open2.id, blind: false, confirm: true });
  assert.ok(
    (await audit(env, 0)).some((row) => row.action === "dispose-open" && row.target === open2.id),
  );
});
