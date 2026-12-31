import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { archive, createSpace, membership } from "../../src/spaces.ts";
import { colleague } from "../site.ts";
import { open, session } from "./browser.ts";

test("startup keeps archived Space drafts and filters only for the current Member and access period", async (t) => {
  const { page, env, me } = await open(t);
  const room = await createSpace(env, me, { name: "样本归档", private: true });
  const { me: member, spaces } = await home(env, me);
  const space = spaces.find((s) => s.id === room.id);
  assert.ok(space);
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "发新帖" }).waitFor();
  await page.evaluate(
    ({ id, space, since }) => {
      for (const key of [
        `${id}:${space}:${since}`,
        `other:${space}:${since}`,
        `${id}:gone:${since}`,
        `${id}:${space}:0${since}`,
      ]) {
        localStorage.setItem(`draft:${key}:new:`, key);
        sessionStorage.setItem(`filter:${key}:post:table`, key);
      }
      localStorage.setItem(`draft:${id}:gone`, "incomplete");
      sessionStorage.setItem(`filter:${id}:gone`, "incomplete");
      localStorage.setItem("theme", "light");
      sessionStorage.setItem("other", "keep");
    },
    { id: member.id, space: room.id, since: space.accessSince },
  );
  await archive(env, me, { ...room, archive: true });
  await page.reload();
  await page.getByRole("button", { name: "发新帖" }).waitFor();
  const key = `${member.id}:${room.id}:${space.accessSince}`;
  assert.deepEqual(await page.evaluate(() => [{ ...localStorage }, { ...sessionStorage }]), [
    { [`draft:${key}:new:`]: key, theme: "light" },
    { [`filter:${key}:post:table`]: key, other: "keep" },
  ]);
});

test("rejoining a private Space while offline drops the earlier membership's drafts and filters", async (t) => {
  const setup = await open(t);
  const { page, env, me: lead } = setup;
  const peer = await colleague(setup, lead);
  const member = (await home(env, peer)).me.id;
  const { id } = await createSpace(env, lead, { name: "展览筹备", private: true });
  await membership(env, lead, { id, member, add: true });
  const { spaces } = await home(env, peer);
  await session(page, env.ORIGIN, peer);
  await page.goto(`${env.ORIGIN}/s/${id}`);
  const write = page.getByRole("button", { name: "发新帖" });
  await write.waitFor();
  await page.evaluate(
    ({ member, spaces }) => {
      for (const space of spaces) {
        const key = `${member}:${space.id}:${space.accessSince}`;
        localStorage.setItem(`draft:${key}:new:`, space.id);
        sessionStorage.setItem(`filter:${key}:post:table`, space.id);
      }
    },
    { member, spaces },
  );
  await page.context().setOffline(true);
  try {
    await membership(env, lead, { id, member, add: false });
    await membership(env, lead, { id, member, add: true });
  } finally {
    await page.context().setOffline(false);
  }
  await page.waitForFunction((id) => !Object.values(localStorage).includes(id), id);
  await write.waitFor();
  assert.deepEqual(
    await page.evaluate(() => [Object.values(localStorage), Object.values(sessionStorage)]),
    [["commons"], ["commons"]],
  );
});
