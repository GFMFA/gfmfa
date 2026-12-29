import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { editProfile } from "../../src/directory.ts";
import { invite, revoke } from "../../src/invitations.ts";
import { deactivate } from "../../src/members.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, follow, membership } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { colorsAt, session, visit } from "./browser.ts";

// #107: a refreshed invitation list cannot still offer an invalid link for copying.
test("revocation from another device withdraws the open invitation link", async (t) => {
  const { page, env, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  const invitation = await invite(env, lead);
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByRole("button", { name: "查看链接" }).click();
  const field = page.getByLabel("邀请链接", { exact: true });
  await field.waitFor();
  await revoke(env, lead, invitation.id);
  await page.clock.fastForward(30000);
  await page.getByRole("button", { name: "撤销邀请" }).waitFor({ state: "detached" });
  assert.equal(await field.count(), 0);
});

// #107 and ADR 0019: saving a local edit must not freeze later membership changes.
test("a saved Space overview still receives new private members", async (t) => {
  const setup = await visit(t);
  const { env, page, messages } = setup;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(setup, lead);
  const { id } = await createSpace(env, lead, { name: "图册编辑", private: true });
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "编辑空间" }).click();
  await page.getByLabel("简介").fill("核对画册的署名");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("核对画册的署名", { exact: true }).waitFor();
  await membership(env, lead, { id, member: (await home(env, peer)).me.id, add: true });
  await page.clock.fastForward(30000);
  await page.getByText("李澄", { exact: true }).waitFor({ timeout: 3500 });
});

// #107: keep expired or revoked history available without obstructing live invitations.
test("an Org Admin can disclose past invitations separately from live links", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  const old = await invite(env, lead, { note: "上期布展" });
  await revoke(env, lead, old.id);
  await invite(env, lead, { note: "新展布置" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByText("新展布置", { exact: true }).waitFor();
  const past = page.getByText("上期布展", { exact: true });
  assert.equal(await past.isVisible(), false);
  await page.getByText(/已失效的邀请/).tap();
  await past.waitFor();
  assert.equal(await page.getByRole("button", { name: "查看链接" }).count(), 1);
});

// #107 touch access: inspecting an earlier link should not send the Member to the top.
test("a phone keeps the selected invitation and the copy action in view", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  for (let i = 1; i <= 12; i++) await invite(env, lead, { note: `春季展览第 ${i} 场` });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByRole("button", { name: "查看链接" }).last().tap();
  const copy = page.getByRole("button", { name: "复制链接" });
  await copy.waitFor();
  for (const target of [page.getByText("春季展览第 1 场", { exact: true }), copy]) {
    const box = await target.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 812);
  }
});

// #107 irreversible decisions: confirm which invitation is being withdrawn.
test("revocation identifies the invitation before the administrator commits", async (t) => {
  const { page, env, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  await invite(env, lead, { email: "print@example.org", note: "印刷组复核" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByRole("button", { name: "撤销邀请" }).click();
  const dialog = page.getByRole("dialog");
  const text = await dialog.innerText();
  assert.match(text, /print@example\.org/);
  assert.match(text, /印刷组复核/);
});

// #107: a collapsed invalid limit must still be reachable when submission is refused.
test("a hidden invalid invitation duration comes back into focus", async (t) => {
  const { page, env, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/admin`);
  const options = page.getByText(/名额、有效期和备注/);
  await options.click();
  const hours = page.getByRole("spinbutton", { name: /有效期/ });
  await hours.fill("99");
  await options.click();
  await page.getByRole("button", { name: "生成邀请链接" }).click();
  assert.ok(await hours.isVisible());
  assert.ok(await hours.evaluate((field) => field === document.activeElement));
});

async function namesakes(setup: Awaited<ReturnType<typeof visit>>, lead: string) {
  const { env } = setup;
  await colleague(setup, lead, "one@example.org", "徐宁");
  const peer = await colleague(setup, lead, "two@example.org", "徐宁");
  await editProfile(env, peer, {
    displayName: "宁宁",
    bio: "展览摄影",
    contacts: "",
    profileVersion: 1,
  });
}

// #107 and ADR 0016: the same real name may identify different Members.
test("a deactivation decision keeps the selected colleague recognizable", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  await namesakes(setup, lead);
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin?section=members`);
  await page.getByRole("button", { name: /管理宁宁.*徐宁/ }).tap({ timeout: 3500 });
  await page.getByRole("button", { name: "停用成员" }).tap();
  const text = await page.getByRole("dialog").innerText();
  assert.match(text, /徐宁/);
  assert.match(text, /宁宁/);
  assert.match(text, /展览摄影/);
  assert.doesNotMatch(text, /@example/);
});

// #107: active colleagues remain findable by initials inside administration.
test("an Org Admin finds a colleague by initials and can clear an empty search", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  await colleague(setup, lead, "one@example.org", "陆青");
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin?section=members`);
  const search = page.getByRole("searchbox", { name: /查找成员/ });
  await search.fill("lq", { timeout: 3500 });
  await page.getByRole("button", { name: "管理陆青" }).waitFor();
  const own = page.getByRole("button", { name: "管理李文" });
  assert.equal(await own.count(), 0);
  await search.fill("不存在的成员");
  await page.getByText(/没有找到/).waitFor();
  await search.clear();
  await own.waitFor();
});

// #107: admission opens readable history, so both person and Space matter.
test("private admission names the selected colleague and the Space before adding", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  await namesakes(setup, lead);
  const { id } = await createSpace(env, lead, { name: "图册编辑", private: true });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "添加成员" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /宁宁/ }).tap();
  const text = await dialog.innerText();
  for (const label of ["徐宁", "宁宁", "展览摄影", "图册编辑", "全部历史"]) {
    assert.ok(text.includes(label), label);
  }
});

// ADR 0017: departure would strand a populated private Space without a manager.
test("the sole private Space Manager sees the handover requirement before leaving", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(setup, lead);
  const { id } = await createSpace(env, lead, { name: "图册编辑", private: true });
  await membership(env, lead, { id, member: (await home(env, peer)).me.id, add: true });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "设李澄为空间负责人" }).waitFor();
  assert.match(await page.getByRole("main").innerText(), /请先.*空间负责人/);
  for (const name of ["辞去空间负责人", "退出空间"]) {
    assert.equal(await page.getByRole("button", { name, disabled: false }).count(), 0);
  }
});

// ADR 0017: the final Member can still leave, with a warning and a way to keep access.
test("the final private Member can review permanent loss and cancel safely", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  const { id } = await createSpace(env, lead, { name: "未发布草图", private: true });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "添加成员" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "辞去空间负责人" }).count(), 0);
  const leave = page.getByRole("button", { name: "退出空间", exact: true });
  await leave.tap();
  const dialog = page.getByRole("dialog");
  const text = await dialog.innerText();
  for (const label of ["未发布草图", "最后一位成员", "永久", "添加成员"]) {
    assert.ok(text.includes(label), label);
  }
  const cancel = dialog.getByRole("button", { name: "取消" });
  assert.ok(await cancel.evaluate((el) => el === document.activeElement));
  await cancel.tap();
  await dialog.waitFor({ state: "detached" });
  assert.ok(await leave.evaluate((el) => el === document.activeElement));
});

// #104 and #107: each step of an irreversible conversion needs a safe keyboard target.
test("keyboard review of the private roster identifies the Space and starts safely", async (t) => {
  const { page, env, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  const { id } = await createSpace(env, lead, { name: "印刷样张" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  const open = page.getByRole("button", { name: "改为私密空间", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "核对名单" }).press("Enter");
  const adjust = dialog.getByRole("button", { name: "调整名单" });
  assert.ok(await adjust.evaluate((el) => el === document.activeElement));
  assert.match(await dialog.innerText(), /印刷样张/);
  await page.keyboard.press("Enter");
  assert.ok(await dialog.getByRole("searchbox").evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.ok(await open.evaluate((el) => el === document.activeElement));
});

// #104: when the trigger disappears, keep confirmation next to the affected invitation.
test("revoking a distant invitation leaves the result in view and focused", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  for (let i = 1; i <= 12; i++) await invite(env, lead, { note: `志愿者第 ${i} 组` });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByRole("button", { name: "撤销邀请" }).last().tap();
  await page.getByRole("button", { name: "确认撤销" }).tap();
  const status = page.getByText("已撤销", { exact: true });
  await status.waitFor();
  assert.ok(
    await status.evaluate((result) => {
      const rect = result.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight && document.activeElement === result;
    }),
  );
});

// ADR 0016: editing the next invitation must not leave a previous shareable link on offer.
test("entering a new recipient dismisses the previously opened link", async (t) => {
  const { page, env, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  await invite(env, lead);
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin`);
  await page.getByRole("button", { name: "查看链接" }).click();
  const field = page.getByLabel("邀请链接", { exact: true });
  await field.waitFor();
  await page.getByLabel(/指定邮箱/).fill("visiting@example.org");
  assert.equal(await field.count(), 0);
});

// #107: navigation away from a long list must not lose the previous reading position.
test("Back returns to the same part of a long invitation list", async (t) => {
  const { page, env, messages } = await visit(t);
  await page.setViewportSize({ width: 960, height: 600 });
  const lead = await bootstrap(env, messages);
  for (let i = 1; i <= 15; i++) await invite(env, lead, { note: `轮值第 ${i} 组` });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/admin`);
  const entry = page.getByText("轮值第 1 组", { exact: true });
  await entry.scrollIntoViewIfNeeded();
  const rail = page.getByRole("navigation", { name: "常用空间" });
  await rail.getByRole("link", { name: "广场" }).click();
  await page.getByRole("heading", { name: "广场" }).waitFor();
  await page.goBack();
  await entry.waitFor();
  const box = await entry.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 600);
});

// #107: empty searches inside the conversion picker must explain how to continue.
test("private roster search explains an empty result without clearing selections", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  const { id } = await createSpace(env, lead, { name: "展览筹备" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "改为私密空间" }).tap();
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("searchbox");
  await field.fill("找不到这位同事");
  assert.match(await dialog.innerText(), /没有找到.*清空/);
  await field.clear();
  assert.ok(await dialog.getByRole("checkbox", { name: "添加李文" }).isChecked());
});

// ADR 0017: a roster too tall for a phone must not hide a contributor warning below the fold.
test("an excluded contributor stays visible above a long private roster", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  await page.setViewportSize({ width: 320, height: 640 });
  const lead = await bootstrap(env, messages);
  const { id } = await createSpace(env, lead, { name: "春季展览" });
  const writer = await colleague(setup, lead);
  await publish(env, writer, opening("校对清单", id));
  for (const [i, realName] of ["林华", "宣明", "周敏", "袁青", "严雨", "苏慕"].entries()) {
    const member = await colleague(setup, lead, `design${i}@example.org`, realName);
    await editProfile(env, member, {
      displayName: `城南美术馆第 ${i + 1} 展厅现场协调与图册印刷流程对接负责人`,
      profileVersion: 1,
      bio: "",
      contacts: "",
    });
    await follow(env, member, { id, following: true });
  }
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "改为私密空间" }).tap();
  await page.getByRole("checkbox", { name: "添加李澄" }).uncheck();
  await page.getByRole("button", { name: "核对名单" }).tap();
  const warning = page.getByRole("dialog").getByText("李澄", { exact: true });
  await warning.waitFor();
  assert.ok(
    await warning.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }),
  );
});

// #107: rechecking excluded contributors also reconciles the selections
// with deactivations that happened while a steward was reviewing the list.
test("the revised roster drops a deactivated follower and counts the new selection", async (t) => {
  const setup = await visit(t, true);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const past = await colleague(setup, lead);
  const writer = await colleague(setup, lead, "fang@example.org", "方宁");
  const { id } = await createSpace(env, lead, { name: "海报定稿" });
  await follow(env, past, { id, following: true });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("改为私密空间").tap();
  await button("核对名单").tap();
  await deactivate(env, lead, { id: (await home(env, past)).me.id });
  await publish(env, writer, opening("灯箱字样", id));
  await button("确认改为私密空间").tap();
  const modal = page.getByRole("dialog");
  await modal.getByText(/名单已更新/).waitFor();
  await modal.getByText("方宁", { exact: true }).waitFor();
  await button("调整名单").tap();
  await modal.getByRole("checkbox", { name: "添加方宁" }).check();
  assert.match(await modal.innerText(), /已选 2 人/);
  await button("核对名单").tap();
  await button("确认改为私密空间").tap();
  await page.getByText("私密", { exact: true }).waitFor();
});

// #107: losing the only selected manager needs a new choice, even when
// the exclusion warning did not change.
test("when the only proposed manager is deactivated the steward can reappoint in place", async (t) => {
  const setup = await visit(t);
  const { page, env, messages } = setup;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(setup, lead);
  const { id } = await createSpace(env, lead, { name: "对稿" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("改为私密空间").click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("checkbox", { name: "添加李澄" }).check();
  await modal.getByRole("checkbox", { name: "设李澄为空间负责人" }).check();
  const appoint = modal.getByRole("checkbox", { name: "设李文为空间负责人" });
  await appoint.uncheck();
  await button("核对名单").click();
  await deactivate(env, lead, { id: (await home(env, peer)).me.id });
  await button("确认改为私密空间").click();
  await modal.getByRole("alert").first().waitFor();
  if (await button("调整名单").isVisible()) await button("调整名单").click();
  assert.match(await modal.innerText(), /已选 1 人/);
  assert.ok(await button("核对名单").isDisabled());
  await appoint.check();
  await button("核对名单").click();
  await button("确认改为私密空间").click();
  await page.getByText("私密", { exact: true }).waitFor();
});

// #107: when an operation is refused, keyboard users must still be in the decision.
test("a refused confirmation keeps the keyboard in the dialog with a safe next action", async (t) => {
  const { page, env, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/admin?section=members`);
  await page.getByRole("button", { name: "管理李文" }).click();
  const trigger = page.getByRole("button", { name: "取消组织管理员", exact: true });
  await trigger.press("Enter");
  const decision = page.getByRole("dialog");
  await decision.getByRole("button", { name: "确认更改" }).press("Enter");
  await decision
    .getByRole("alert")
    .filter({ hasText: /另一位成员/ })
    .waitFor();
  assert.ok(await decision.evaluate((el) => el.contains(document.activeElement)));
  const cancel = decision.getByRole("button", { name: "取消", exact: true });
  if (!(await cancel.evaluate((el) => el === document.activeElement)))
    await page.keyboard.press("Tab");
  assert.ok(await cancel.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  await decision.waitFor({ state: "hidden" });
  assert.ok(await trigger.evaluate((el) => el === document.activeElement));
});

// #107. The location marker and the transient press are separate cues.
test("pressing an admin destination leaves the navigation baseline clear", async (t) => {
  const { page, env, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/admin?section=orphans`);
  const invites = page.getByRole("link", { name: "邀请成员" });
  const box = await invites.boundingBox();
  assert.ok(box);
  const baseline = () => colorsAt(invites, 3, 5, box.height / 2 - 2);
  const before = await baseline();
  await invites.hover();
  const over = await colorsAt(invites, 1, 5, -10);
  await page.mouse.down();
  assert.notDeepEqual(await colorsAt(invites, 1, 5, -10), over);
  assert.deepEqual(await baseline(), before);
  await page.mouse.move(0, 0);
  await page.mouse.up();
});
