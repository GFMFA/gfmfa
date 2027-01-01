import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import { copy, copyPlan } from "../src/copy.ts";
import { drive, folder, organize } from "../src/drive.ts";
import { changeEmail, finishRecovery, startChange, startRecovery } from "../src/email.ts";
import worker from "../src/index.ts";
import { invitations, invite } from "../src/invitations.ts";
import { deactivate, forceSignOut, setOrgAdmin, signOut } from "../src/members.ts";
import { publish, readPost } from "../src/posts.ts";
import {
  archive,
  createSpace,
  dispose,
  leave,
  makePrivate,
  manager,
  membership,
  orphans,
  overview,
} from "../src/spaces.ts";
import { bin, erase, eraseItem, expireTrash, trash, trashItem } from "../src/trash.ts";
import { opening } from "./post-data.ts";
import { exchange, google, png, stored } from "./provider.ts";
import { codeFor, colleague, login, noWrites, pair } from "./site.ts";

test("racing peer demotions leave one active Org Admin and revoke the loser's invitations", async () => {
  const { env, admin: first, member: second } = await pair();
  const a = (await home(env, first)).me;
  const b = (await home(env, second)).me;
  await setOrgAdmin(env, first, { id: b.id, orgAdmin: true });
  const linkA = await invite(env, first);
  const linkB = await invite(env, second);
  const results = await Promise.allSettled([
    setOrgAdmin(env, first, { id: b.id, orgAdmin: false }),
    setOrgAdmin(env, second, { id: a.id, orgAdmin: false }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const survivor = (await home(env, first)).me.orgAdmin ? first : second;
  const former = survivor === first ? second : first;
  const invites = await invitations(env, survivor);
  const lost = survivor === first ? linkB : linkA;
  assert.equal(invites.find((row) => row.id === lost.id)?.state, "revoked");
  await assert.rejects(invitations(env, former));
  await assert.rejects(
    setOrgAdmin(env, survivor, { id: (await home(env, survivor)).me.id, orgAdmin: false }),
  );
});

test("all sign-out scopes work independently of R2 availability", async () => {
  const setup = await pair();
  const { env, admin: orgAdmin, member: first } = setup;
  const second = await login(setup, "li@example.org");
  const id = (await home(env, first)).me.id;
  await signOut(noWrites(env), first, { all: false });
  await assert.rejects(home(env, first));
  assert.equal((await home(env, second)).me.id, id);
  const next = await login(setup, "li@example.org");
  await signOut(noWrites(env), second, { all: true });
  await assert.rejects(home(env, second));
  await assert.rejects(home(env, next));
  const recovered = await login(setup, "li@example.org");
  await assert.rejects(forceSignOut(env, recovered, { id: (await home(env, orgAdmin)).me.id }));
  await forceSignOut(noWrites(env), orgAdmin, { id });
  await assert.rejects(home(env, recovered));
  assert.equal((await home(env, await login(setup, "li@example.org"))).me.id, id);
});

test("all previously ledger-coupled operations commit to D1 during an R2 write outage", async (t) => {
  const setup = await pair("peer@example.org", "周青");
  const { env, messages, admin } = setup;
  const peer = setup.member;
  const third = await colleague(setup, admin, "third@example.org", "陈明");
  const adminId = (await home(env, admin)).me.id;
  const peerId = (await home(env, peer)).me.id;
  const thirdId = (await home(env, third)).me.id;
  google(t);

  let r2PutCalls = 0;
  const brokenR2 = {
    ...noWrites(env),
    VAULT: new Proxy(env.VAULT, {
      get(bucket, key) {
        if (key === "put") {
          return async () => {
            r2PutCalls++;
            throw new Error("Simulated R2 write outage");
          };
        }
        const prop = Reflect.get(bucket, key);
        return typeof prop === "function" ? prop.bind(bucket) : prop;
      },
    }),
  };

  // 1. Email rebinding (self changeEmail)
  await startChange(brokenR2, peer, { email: "peer2@example.org" });
  await changeEmail(brokenR2, peer, {
    oldCode: codeFor(messages, "peer@example.org"),
    newCode: codeFor(messages, "peer2@example.org"),
  });
  assert.equal((await home(env, peer)).me.email, "peer2@example.org");

  // 2. Org Admin role promote & demote
  await setOrgAdmin(brokenR2, admin, { id: peerId, orgAdmin: true });
  assert.equal((await home(env, peer)).me.orgAdmin, true);
  await setOrgAdmin(brokenR2, admin, { id: peerId, orgAdmin: false });
  assert.equal((await home(env, peer)).me.orgAdmin, false);

  // 3. Space Manager changes and auto-promotion + private removal and departure
  const priv = await createSpace(brokenR2, admin, { name: "私密组", private: true });
  await membership(brokenR2, admin, { id: priv.id, member: peerId, add: true });
  await membership(brokenR2, admin, { id: priv.id, member: thirdId, add: true });
  await manager(brokenR2, admin, { id: priv.id, member: peerId, appoint: true });
  assert.equal((await overview(env, peer, priv)).steward, true);
  await manager(brokenR2, admin, { id: priv.id, member: peerId, appoint: false });
  assert.equal((await overview(env, peer, priv)).steward, false);
  await membership(brokenR2, admin, { id: priv.id, member: thirdId, add: false });
  await assert.rejects(overview(env, third, priv));
  await leave(brokenR2, peer, priv);
  await assert.rejects(overview(env, peer, priv));

  // Auto-promotion on sole manager deactivation
  const succession = await createSpace(brokenR2, peer, { name: "交接组", private: true });
  await membership(brokenR2, peer, { id: succession.id, member: thirdId, add: true });
  // 4. Member deactivation (+ auto-promotion of thirdId)
  await deactivate(brokenR2, admin, { id: peerId });
  await assert.rejects(home(env, peer));
  assert.equal((await overview(env, third, succession)).steward, true);

  // Email rebinding via Org Admin recovery (finishRecovery)
  await startRecovery(brokenR2, admin, { id: peerId, email: "peer3@example.org", confirmed: true });
  await finishRecovery(brokenR2, admin, {
    id: peerId,
    code: codeFor(messages, "peer3@example.org"),
  });
  const recoveredPeer = await login(setup, "peer3@example.org");
  assert.equal((await home(env, recoveredPeer)).me.email, "peer3@example.org");

  // 5. Orphaned Space marking + permanent blind Space disposal
  await leave(brokenR2, admin, { id: priv.id, confirm: true });
  assert.ok((await orphans(env, admin)).some((o) => o.id === priv.id));
  await dispose(brokenR2, admin, { id: priv.id, blind: true, confirm: true });
  assert.ok(!(await orphans(env, admin)).some((o) => o.id === priv.id));

  // 6. Open-to-private Space conversion + open/private permanent disposal
  const openRoom = await createSpace(brokenR2, admin, { name: "公开组", private: false });
  await makePrivate(brokenR2, admin, {
    id: openRoom.id,
    members: [adminId],
    managers: [adminId],
    excluded: [],
  });
  assert.equal((await overview(env, admin, openRoom)).private, true);
  await archive(brokenR2, admin, { id: openRoom.id, archive: true });
  await dispose(brokenR2, admin, { id: openRoom.id, blind: false, confirm: true });
  await assert.rejects(overview(env, admin, openRoom));

  // Immediate sensitive purge (Post, Entry, Drive File)
  const p = await publish(brokenR2, admin, opening("敏感主帖"));
  const r = await publish(brokenR2, admin, { ...opening("敏感回复"), post: p.post });
  await erase(brokenR2, admin, { id: r.entry, kind: "entry", confirm: true, fromTrash: false });
  await erase(brokenR2, admin, { id: p.post, kind: "post", confirm: true, fromTrash: false });
  const f = await stored(brokenR2, admin, "机密.png", png);
  await eraseItem(brokenR2, admin, { id: f.file, version: 1, confirm: true, fromTrash: false });
  await assert.rejects(readPost(env, admin, { id: p.post }));
  assert.equal(
    (await drive(env, admin, { space: "commons" })).items.some((item) => item.id === f.file),
    false,
  );

  // Background Trash expiry
  const p2 = await publish(brokenR2, admin, opening("过期帖子"));
  await trash(brokenR2, admin, { id: p2.post, kind: "post" });
  const f2 = await stored(brokenR2, admin, "过期.png", png);
  await trashItem(brokenR2, admin, { id: f2.file, version: 1 });
  const expired = await expireTrash(brokenR2, Date.now() + 31 * 86400000);
  assert.equal(expired, 2);
  assert.deepEqual(await bin(env, admin, { space: "commons" }), []);

  assert.equal(
    r2PutCalls,
    0,
    "Member mutations and Trash expiry must perform zero synchronous R2 writes",
  );
});

test("D1 batch guards serialize racing collaborator replies, folder cycles, and copy-vs-erase", async (t) => {
  const { env, admin, member } = await pair();
  google(t);

  // Solo author erasing a whole Post racing against a collaborator reply
  const own = await publish(env, member, opening("我的帖子"));
  const [replyRes, eraseRes] = await Promise.allSettled([
    publish(env, admin, { ...opening("协作回复"), post: own.post }),
    erase(env, member, { id: own.post, kind: "post", confirm: true, fromTrash: false }),
  ]);
  if (replyRes.status === "fulfilled") {
    assert.equal(eraseRes.status, "rejected", "Author erase must fail once a reply exists");
    const page = await readPost(env, admin, { id: own.post });
    assert.match(JSON.stringify(page), /协作回复/);
  } else {
    assert.equal(eraseRes.status, "fulfilled");
    await assert.rejects(readPost(env, admin, { id: own.post }));
  }

  // Concurrent mutual folder moves cannot create a parent cycle
  const folderA = await folder(env, admin, { space: "commons", name: "甲" });
  const folderB = await folder(env, admin, { space: "commons", name: "乙" });
  const moveResults = await Promise.allSettled([
    organize(env, admin, { id: folderA.id, version: 1, parent: folderB.id, name: "甲" }),
    organize(env, admin, { id: folderB.id, version: 1, parent: folderA.id, name: "乙" }),
  ]);
  assert.equal(moveResults.filter((r) => r.status === "fulfilled").length, 1);
  const roots = (await drive(env, admin, { space: "commons" })).items;
  const root = roots.find((item) => item.id === folderA.id || item.id === folderB.id);
  assert.ok(root);
  const child = root.id === folderA.id ? folderB.id : folderA.id;
  const nested = await drive(env, admin, { space: "commons", parent: root.id });
  assert.ok(nested.items.some((item) => item.id === child));
  assert.equal(roots.filter((item) => item.id === folderA.id || item.id === folderB.id).length, 1);

  // Concurrent copy vs source erase never leaves a dangling handle
  const src = await stored(env, admin, "源图.png", png);
  const plan = await copyPlan(env, admin, { space: "commons", handle: src.handle });
  const [copyRes, purgeRes] = await Promise.allSettled([
    copy(env, admin, {
      space: "commons",
      handle: src.handle,
      name: "副本.png",
      operation: crypto.randomUUID(),
      audience: plan.audience,
      confirmed: false,
    }),
    eraseItem(env, admin, { id: src.file, version: 1, confirm: true, fromTrash: false }),
  ]);
  assert.equal(purgeRes.status, "fulfilled");
  const assertReadableCopy = async (id: string) => {
    const listing = await drive(env, admin, { space: "commons" });
    const copied = listing.items.find((item) => item.id === id);
    assert.ok(copied?.handle);
    const { origin, cookie } = await exchange(env, admin);
    const response = await worker.fetch(
      new Request(`${origin}/m/${copied.handle}`, { headers: { cookie } }),
      env,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png);
  };
  if (copyRes.status === "fulfilled") await assertReadableCopy(copyRes.value.id);

  // Exercise the successful ordering even when the race favors erasure.
  const other = await stored(env, admin, "另一源图.png", png);
  const otherPlan = await copyPlan(env, admin, { space: "commons", handle: other.handle });
  const saved = await copy(env, admin, {
    space: "commons",
    handle: other.handle,
    name: "保留副本.png",
    operation: crypto.randomUUID(),
    audience: otherPlan.audience,
    confirmed: false,
  });
  await eraseItem(env, admin, { id: other.file, version: 1, confirm: true, fromTrash: false });
  await assertReadableCopy(saved.id);
});
