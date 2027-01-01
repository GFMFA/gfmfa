import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { home } from "../../src/admission.ts";
import { editProfile } from "../../src/directory.ts";
import { deactivate } from "../../src/members.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, follow } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { bootstrap, colleague } from "../site.ts";
import { capture, localReply, session, visit } from "./browser.ts";

// #107 story 57 and ADR 0019. Interrupt only the read after saving.
// https://playwright.dev/docs/api/class-route#route-abort
test("the last Space overview stays readable while a failed refresh can be retried", async (t) => {
  const { env, page, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  const { id } = await createSpace(env, lead, { name: "印刷", description: "初稿" });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  await page.getByRole("button", { name: "编辑空间" }).click();
  await page.getByLabel("简介").fill("校对稿");
  await page.route("**/api/overview", (route) => route.abort("connectionreset"), { times: 1 });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const notice = page.getByRole("alert").filter({ hasText: /空间概况/ });
  await notice.waitFor();
  assert.ok(await page.getByText("初稿", { exact: true }).isVisible());
  await capture(page, "overview-retry");
  await notice.getByRole("button", { name: "重试" }).click();
  await page.getByText("校对稿", { exact: true }).waitFor();
  assert.equal(await notice.count(), 0);
});

async function colleagues(t: TestContext, phone = false) {
  const site = await visit(t, phone);
  const { env, page, messages } = site;
  const lead = await bootstrap(env, messages);
  const peer = await colleague(site, lead);
  const { me } = await home(env, peer);
  await session(page, env.ORIGIN, lead);
  await page.clock.install();

  async function openRoster(id: string) {
    await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
    const button = page.getByRole("button", { name: "改为私密空间" });
    if (phone) await button.tap();
    else await button.click();
    return page.getByRole("dialog");
  }

  return {
    ...site,
    lead,
    peer,
    openRoster,
    deactivatePeer: () => deactivate(env, lead, { id: me.id }),
  };
}

const profile = {
  displayName: "小澄",
  bio: "书籍装帧",
  contacts: "",
  profileVersion: 1,
};

// ADRs 0016 and 0017. A pending admission must stop showing an inactive Member.
test("deactivation withdraws a pending private admission and its profile", async (t) => {
  const setup = await colleagues(t, true);
  const { env, page, lead, peer, deactivatePeer } = setup;
  await colleague(setup, lead, "xu@example.org", "许颜");
  await editProfile(env, peer, profile);
  const { id } = await createSpace(env, lead, { name: "封面校样", private: true });
  await page.goto(`${env.ORIGIN}/s/${id}?tab=manage`);
  const add = page.getByRole("button", { name: "添加成员" });
  const dialog = page.getByRole("dialog");
  await add.tap();
  await dialog.getByRole("button", { name: /小澄/ }).tap();
  await dialog.getByText("书籍装帧").waitFor();
  await dialog.getByRole("button", { name: "确认添加" }).waitFor();
  await deactivatePeer();
  await page.clock.fastForward(30000);
  await dialog.waitFor({ state: "detached" });
  await add.tap();
  await dialog.getByRole("button", { name: /许颜/ }).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /小澄|李澄|书籍装帧/);
});

// #107 and ADR 0017. Reconcile the active roster without resetting a manual selection.
test("the conversion picker drops a deactivated follower while preserving other choices", async (t) => {
  const setup = await colleagues(t);
  const { env, page, lead, peer, openRoster, deactivatePeer } = setup;
  await colleague(setup, lead, "xu@example.org", "许颜");
  await editProfile(env, peer, profile);
  const { id } = await createSpace(env, lead, { name: "画册校对" });
  await follow(env, peer, { id, following: true });
  const dialog = await openRoster(id);
  const added = dialog.getByRole("checkbox", { name: "添加许颜" });
  await added.check();
  await dialog.getByText("书籍装帧").waitFor();
  await dialog.getByText("已选 3 人").waitFor();
  await deactivatePeer();
  await page.clock.fastForward(30000);
  await dialog.getByText("书籍装帧").waitFor({ state: "detached" });
  assert.doesNotMatch(await dialog.innerText(), /小澄|李澄/);
  assert.match(await dialog.innerText(), /已选 2 人/);
  assert.ok(await added.isChecked());
  assert.ok(await dialog.getByRole("checkbox", { name: "设李文为空间负责人" }).isChecked());
  await capture(page, "conversion-active-members");
});

// ADR 0017. This decision expires before a commit, when the directory refreshes.
test("losing the proposed manager during review calls for a fresh choice", async (t) => {
  const { env, lead, page, openRoster, deactivatePeer } = await colleagues(t, true);
  const { id } = await createSpace(env, lead, { name: "印前校对" });
  const dialog = await openRoster(id);
  const own = dialog.getByRole("checkbox", { name: "设李文为空间负责人" });
  const review = dialog.getByRole("button", { name: "核对名单" });
  const confirm = dialog.getByRole("button", { name: "确认改为私密空间" });
  await dialog.getByRole("checkbox", { name: "添加李澄" }).check();
  await dialog.getByRole("checkbox", { name: "设李澄为空间负责人" }).check();
  await own.uncheck();
  await review.tap();
  await confirm.waitFor();
  await deactivatePeer();
  await page.clock.fastForward(30000);
  await dialog.getByText(/名单已更新/).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /李澄/);
  assert.equal(await confirm.count(), 0);
  assert.ok(await review.isDisabled());
  await own.check();
  await review.tap();
  await confirm.tap();
  await page.getByText("私密", { exact: true }).waitFor();
});

// #107 story 51. A revised warning only lists active contributors.
test("an excluded contributor leaving the directory invalidates the warning", async (t) => {
  const { env, lead, page, peer, openRoster, deactivatePeer } = await colleagues(t);
  const { id } = await createSpace(env, lead, { name: "装订" });
  await publish(env, peer, opening("装订尺寸", id));
  const dialog = await openRoster(id);
  const review = dialog.getByRole("button", { name: "核对名单" });
  const warning = dialog.getByText("未添加到私密空间的成员");
  await dialog.getByRole("checkbox", { name: "添加李澄" }).uncheck();
  await review.click();
  await warning.waitFor();
  await dialog.getByText("李澄", { exact: true }).waitFor();
  await deactivatePeer();
  await page.clock.fastForward(30000);
  await review.waitFor();
  await review.click();
  await dialog.getByRole("button", { name: "确认改为私密空间" }).waitFor();
  assert.equal(await warning.count(), 0);
  assert.doesNotMatch(await dialog.innerText(), /李澄/);
});

// ADRs 0016 and 0017. Delay a real directory response without replacing its contents.
// https://playwright.dev/docs/api/class-route#route-fetch
test("a late conversion review cannot bring back an inactive Member", async (t) => {
  const setup = await colleagues(t);
  const { env, lead, page, openRoster, deactivatePeer } = setup;
  const writer = await colleague(setup, lead, "xu@example.org", "许颜");
  const { id } = await createSpace(env, lead, { name: "二次校对" });
  const dialog = await openRoster(id);
  await dialog.getByRole("checkbox", { name: "添加李澄" }).waitFor();
  await dialog.getByRole("button", { name: "核对名单" }).click();
  await publish(env, writer, opening("成册", id));
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/directory",
    async (route) => {
      const response = await localReply(env, route.request());
      held.resolve();
      await release.promise;
      await route.fulfill(response);
    },
    { times: 1 },
  );
  try {
    await dialog.getByRole("button", { name: "确认改为私密空间" }).click();
    await held.promise;
    await deactivatePeer();
    await editProfile(env, lead, {
      displayName: "校对员",
      bio: "",
      contacts: "",
      profileVersion: 1,
    });
    await page.clock.fastForward(30000);
    await dialog.getByText(/空间负责人.*校对员/).waitFor();
  } finally {
    release.resolve();
  }
  await dialog.getByText("许颜", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "调整名单" }).click();
  await dialog.getByRole("checkbox", { name: "添加许颜" }).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /李澄/);
  assert.match(await dialog.innerText(), /校对员/);
});

// #107 story 57. A modal picker must offer its own retry when the directory is offline.
// https://playwright.dev/docs/api/class-route#route-abort
test("a steward can retry a directory refresh without abandoning the roster", async (t) => {
  const setup = await colleagues(t, true);
  const { env, lead, page, openRoster, deactivatePeer } = setup;
  await colleague(setup, lead, "xu@example.org", "许颜");
  const { id } = await createSpace(env, lead, { name: "试印" });
  const dialog = await openRoster(id);
  const added = dialog.getByRole("checkbox", { name: "添加许颜" });
  const departing = dialog.getByRole("checkbox", { name: "添加李澄" });
  await added.check();
  await departing.waitFor();
  await page.route("**/api/directory", (route) => route.abort("connectionreset"));
  await deactivatePeer();
  await page.clock.fastForward(30000);
  const notice = dialog.getByRole("alert").filter({ hasText: /网络/ });
  await notice.waitFor();
  await capture(page, "conversion-retry");
  await page.unroute("**/api/directory");
  await notice.getByRole("button", { name: "重试" }).tap();
  await departing.waitFor({ state: "detached" });
  assert.ok(await added.isChecked());
  assert.equal(await notice.count(), 0);
});

// #107 story 51. Eligibility can also end before a new warning reaches the screen.
// https://playwright.dev/docs/api/class-route#route-continue
test("the new exclusion warning omits contributors already absent on recheck", async (t) => {
  const { env, lead, page, peer, openRoster, deactivatePeer } = await colleagues(t);
  const { id } = await createSpace(env, lead, { name: "定稿" });
  const dialog = await openRoster(id);
  await dialog.getByRole("button", { name: "核对名单" }).click();
  await publish(env, peer, opening("付印时间", id));
  await page.route(
    "**/api/directory",
    async (route) => {
      await deactivatePeer();
      await route.continue();
    },
    { times: 1 },
  );
  await dialog.getByRole("button", { name: "确认改为私密空间" }).click();
  await dialog.getByText(/名单已更新/).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /李澄|未添加到私密空间的成员/);
});
