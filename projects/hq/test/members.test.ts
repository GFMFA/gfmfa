import assert from "node:assert/strict";
import { test } from "node:test";
import { activity } from "../src/activity.ts";
import { home, requestCode, verifyCode } from "../src/admission.ts";
import { directory, editProfile, roster } from "../src/directory.ts";
import { changeEmail, finishRecovery, startChange, startRecovery } from "../src/email.ts";
import { invitations, invite } from "../src/invitations.ts";
import { correctName, deactivate, reactivate, setOrgAdmin } from "../src/members.ts";
import { codeFor, colleague, login, org, pair, site, snapshot } from "./site.ts";

// #91 and #107. Known readings of 林雨 and 小满 are independent of the pinyin library.
test("the directory finds colleagues by names or pinyin without exposing email or Spaces", async () => {
  const setup = await org();
  const { env, admin: orgAdmin } = setup;
  const member = await colleague(setup, orgAdmin, "lin@example.org", "林雨");
  const { id, profileVersion } = (await home(env, member)).me;
  const bio = "平面设计 '丝印'\n第二行\r\n第三行 — 样例";
  await editProfile(env, member, {
    profileVersion,
    displayName: "小满",
    bio,
    contacts: "内线 101",
  });
  for (const query of ["林雨", "小满", "LinYu", "xyZ", "xm", "LY", "xiaoman"]) {
    const results = await directory(env, orgAdmin, { query });
    if (query === "xyZ") {
      assert.deepEqual(results, []);
      continue;
    }
    assert.deepEqual(
      results.map((row) => row.id),
      [id],
    );
    const [person] = results;
    assert.equal(person.bio, bio);
    assert.equal(person.displayName, "小满");
  }
  // Replay the same way as the browser fixtures. Reading the profile must preserve its text.
  const replay = await site();
  await replay.env.DB.exec(await snapshot(env.DB));
  const selected = await directory(replay.env, orgAdmin, { member: id });
  assert.equal(selected[0].bio, bio);
  assert.deepEqual(
    selected.map((person) => person.realName),
    ["林雨"],
  );
  assert.equal(selected[0].contacts, "内线 101");
  assert.doesNotMatch(JSON.stringify(selected), /example.org|李文/);
  const peers = await directory(env, member);
  assert.equal(peers.find((m) => m.realName === "李文")?.orgAdmin, true);
  assert.doesNotMatch(JSON.stringify(peers), /example.org|email|spaces|commons/i);

  // #107, story 6. These surname readings must remain searchable after a correction.
  for (const [realName, ...queries] of [
    ["单于", "chanyu", "cy"],
    ["曾红", "zenghong"],
    ["尉迟明", "yuchiming"],
    ["万俟明", "moqiming"],
  ]) {
    await correctName(env, orgAdmin, { id, realName });
    for (const query of queries) {
      const matches = await directory(env, orgAdmin, { query });
      assert.deepEqual(
        matches.map((person) => person.realName),
        [realName],
        query,
      );
    }
  }
});

// #101. A personal notice never caches either real name.
test("only another active Member receives a private real-name correction notice", async () => {
  const { env, admin: orgAdmin, member } = await pair();
  const id = (await home(env, member)).me.id;
  await assert.rejects(correctName(env, member, { id, realName: "林风" }));
  await correctName(env, orgAdmin, { id, realName: "李成" });
  await correctName(env, orgAdmin, { id: (await home(env, orgAdmin)).me.id, realName: "李闻" });
  const personal = await activity(env, member);
  assert.deepEqual(
    personal.notices.map((n) => n.text),
    ["组织管理员修改了你的真实姓名，前往个人资料查看。"],
  );
  assert.doesNotMatch(JSON.stringify(personal), /李成|李澄/);
  assert.deepEqual((await activity(env, orgAdmin)).notices, []);
  assert.equal((await home(env, member)).me.realName, "李成");
});

// #100, #101. Reactivation keeps identity but opens a new eligibility period.
test("deactivation closes the profile and reactivation keeps only the same regular identity", async () => {
  const setup = await pair();
  const { env, messages, admin: orgAdmin, member } = setup;
  const { id, profileVersion } = (await home(env, member)).me;
  await editProfile(env, member, {
    profileVersion,
    displayName: "青山",
    bio: "写作",
    contacts: "电话分机 101",
  });
  await correctName(env, orgAdmin, { id, realName: "李青" });
  await setOrgAdmin(env, orgAdmin, { id, orgAdmin: true });
  const invitation = await invite(env, member);
  const email = "li@example.org";
  await requestCode(env, { email });
  const previous = codeFor(messages, email);
  await deactivate(env, orgAdmin, { id });
  await assert.rejects(home(env, member));
  assert.deepEqual(await directory(env, orgAdmin, { query: "青山" }), []);
  assert.equal(
    (await invitations(env, orgAdmin)).find((i) => i.id === invitation.id)?.state,
    "revoked",
  );
  await correctName(env, orgAdmin, { id, realName: "李清" });
  await reactivate(env, orgAdmin, { id });
  await assert.rejects(verifyCode(env, { email, code: previous }));
  const fresh = await login(setup, email);
  const { me } = await home(env, fresh);
  assert.deepEqual(
    [me.id, me.orgAdmin, me.displayName, me.realName, me.bio, me.contacts],
    [id, false, "青山", "李清", "", ""],
  );
  assert.deepEqual((await activity(env, fresh)).notices, []);
  await assert.rejects(deactivate(env, orgAdmin, { id: (await home(env, orgAdmin)).me.id }));
});

// #100: the session proves neither mailbox. Swapping purposes must fail.
test("changing the login email requires both codes and keeps the Member identifier", async () => {
  const setup = await pair();
  const { env, messages, admin: orgAdmin, member } = setup;
  const { me } = await home(env, member);
  const email = "fresh@example.org";
  await startChange(env, member, { email });
  const oldCode = codeFor(messages, me.email);
  const newCode = codeFor(messages, email);
  await assert.rejects(changeEmail(env, member, { oldCode: newCode, newCode: oldCode }));
  assert.equal((await home(env, member)).me.email, me.email);
  await changeEmail(env, member, { oldCode, newCode });
  const updated = await login(setup, email);
  assert.equal((await home(env, updated)).me.id, me.id);
  const reused = await colleague(setup, orgAdmin, me.email);
  assert.notEqual((await home(env, reused)).me.id, me.id);
});

// #100, #101. One Org Admin independently checks identity before
// the replacement inbox proves ownership. Neither step alone transfers access.
test("lost-inbox recovery requires deactivation and a distinct recovery code", async () => {
  const setup = await pair();
  const { env, messages, admin: orgAdmin, member } = setup;
  const id = (await home(env, member)).me.id;
  const claim = { id, email: "else@example.org", confirmed: true };
  await assert.rejects(startRecovery(env, orgAdmin, claim));
  await deactivate(env, orgAdmin, { id });
  await assert.rejects(startRecovery(env, orgAdmin, { ...claim, confirmed: false }));
  await startRecovery(env, orgAdmin, claim);
  const code = codeFor(messages, claim.email);
  await assert.rejects(verifyCode(env, { email: claim.email, code }));
  await assert.rejects(
    finishRecovery(env, orgAdmin, { id, code: code === "123456" ? "654321" : "123456" }),
  );
  await finishRecovery(env, orgAdmin, { id, code });
  const recovered = await login(setup, claim.email);
  assert.equal((await home(env, recovered)).me.id, id);
  await assert.rejects(home(env, member));
});

// #102. Organization management, unlike the directory, includes deactivated identities.
test("only Org Admins can identify deactivated invitees without reopening their profiles", async () => {
  const { env, admin: orgAdmin, member } = await pair();
  const id = (await home(env, member)).me.id;
  await assert.rejects(roster(env, member));
  await deactivate(env, orgAdmin, { id });
  const report = await roster(env, orgAdmin);
  const old = report.find((m) => m.id === id);
  assert.ok(old);
  assert.equal(old.active, false);
  assert.equal(old.realName, "李澄");
  assert.doesNotMatch(JSON.stringify(old), /bio|contacts|email|spaces/i);
});

// #107: the second device submits an earlier version of the same profile.
test("a stale profile form cannot supersede changes saved on another device", async () => {
  const { env, admin: member } = await org();
  const first = (await home(env, member)).me;
  await editProfile(env, member, { ...first, bio: "负责布展" });
  await assert.rejects(editProfile(env, member, { ...first, displayName: "南山" }), /资料已更新/);
  const current = (await home(env, member)).me;
  assert.equal(current.bio, "负责布展");
  assert.equal(current.displayName, first.displayName);
});
