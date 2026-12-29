import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Locator } from "playwright";
import { publish } from "../../src/posts.ts";
import { opening } from "../post-data.ts";
import { google, png, stored } from "../provider.ts";
import { bootstrap } from "../site.ts";
import { capture, colorsAt, session, visit } from "./browser.ts";

// WCAG 2.2 relative luminance, applied to painted RGB samples.
function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: number[], two: number[]) {
  const a = luminance(one) + 0.05;
  const b = luminance(two) + 0.05;
  return Math.max(a, b) / Math.min(a, b);
}

async function photos(t: TestContext) {
  const { env, page, messages } = await visit(t);
  const me = await bootstrap(env, messages);
  google(t);
  const photo = await stored(env, me, "渡口.png", png);
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?tab=drive&layout=grid`);
  return { page, photo, file: page.getByRole("button", { name: "预览渡口.png" }) };
}

// #107. The viewer stays dark even when the surrounding page is light.
test("hovering the photo download keeps the label legible", async (t) => {
  const { page, file } = await photos(t);
  await file.click();
  const download = page.getByRole("link", { name: "下载原件" });
  await download.hover();
  await capture(page, "download-hover");
  const box = await download.boundingBox();
  assert.ok(box);
  // Sample the toolbar just beside the text and the most opaque ink along its middle.
  const [surface, ...line] = await colorsAt(download, -3, Math.floor(box.width) + 3);
  const ratio = Math.max(...line.map((pixel) => contrast(surface, pixel)));
  assert.ok(ratio >= 4.5, `Rendered contrast ${ratio.toFixed(2)}:1`);
});

// #107. A delay before a static cue is fine. The cue itself must not move.
test("the photo loading cue stays still when the system requests reduced motion", async (t) => {
  const { page, photo, file } = await photos(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const delivery = Promise.withResolvers<void>();
  await page.route(`**/m/${photo.handle}`, async (route) => {
    await delivery.promise;
    await route.continue();
  });
  try {
    await file.click();
    const waiting = page.getByRole("status", { name: "正在加载图片" });
    await waiting.waitFor();
    assert.ok(
      await waiting.evaluate((el) =>
        el.getAnimations().every((animation) => animation.effect?.getTiming().duration === 0),
      ),
    );
    await capture(page, "static-photo-wait");
  } finally {
    delivery.resolve();
  }
  await page.getByRole("dialog").getByRole("img", { name: "渡口.png" }).waitFor();
});

async function staticHover(target: Locator) {
  await target.hover();
  const moving = await target.evaluate((element) =>
    document.getAnimations().some(({ effect }) => {
      const surface = effect instanceof KeyframeEffect ? effect.target : null;
      return surface?.contains(element) && Number(effect?.getTiming().duration) > 0;
    }),
  );
  assert.equal(moving, false);
}

// #107. The card and its nested action must honor the same system setting.
test("a Drive photo responds to hover without motion when requested", async (t) => {
  const { page, file } = await photos(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await staticHover(file);
});

// #107. Inspecting a File and following its separate Drive link are distinct targets.
test("the Drive source link respects the same static feedback setting", async (t) => {
  const { page, env, messages } = await visit(t);
  const me = await bootstrap(env, messages);
  google(t);
  const photo = await stored(env, me, "早班船.png", png);
  const { post } = await publish(env, me, {
    ...opening(""),
    blocks: [
      {
        type: "reference",
        id: crypto.randomUUID(),
        schemaVersion: 1,
        data: { kind: "file", target: photo.file },
      },
    ],
  });
  await session(page, env.ORIGIN, me);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  await staticHover(page.getByRole("link", { name: /网盘.*早班船.png/ }));
});

async function draft(t: TestContext) {
  const { env, page, messages } = await visit(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("发新帖").press("Enter");
  const body = page.getByRole("textbox", { name: "正文", exact: true });
  await body.waitFor();
  return { page, body, button };
}

// #107. The editing surface needs the same 2 px ring and gap on both sides.
test("tabbing to the body makes both sides of the editing area identifiable", async (t) => {
  const { page, body } = await draft(t);
  await body.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert.ok(await body.evaluate((el) => document.activeElement === el));
  await capture(page, "body-focus");
  const box = await body.boundingBox();
  assert.ok(box);
  for (const side of [
    await colorsAt(body, -4, 4),
    (await colorsAt(body, box.width, 4)).reverse(),
  ]) {
    assert.deepEqual(side[0], side[1]);
    assert.deepEqual(side[2], side[3]);
    assert.ok(contrast(side[1], side[2]) >= 3, JSON.stringify(side));
  }
});

// #107. A selected format needs a distinguishable indicator beyond the tinted fill.
test("applying bold adds a visible mark below the icon", async (t) => {
  const { page, body, button } = await draft(t);
  await body.fill("渡口集合");
  await page.keyboard.press("Control+a");
  const bold = button("加粗");
  const box = await bold.boundingBox();
  assert.ok(box);
  const marked = async () => {
    const [edge, ...band] = await colorsAt(bold, 3, Math.floor(box.width) - 6, box.height / 2 - 5);
    return band.some((pixel) => contrast(edge, pixel) >= 3);
  };
  assert.equal(await marked(), false);
  await bold.click();
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: "加粗", pressed: true }).waitFor();
  await capture(page, "bold-mark");
  assert.equal(await marked(), true);
});

// #107. A mark in the margin identifies the active option without relying on hue alone.
test("switching sort order moves the visible selection mark", async (t) => {
  const { env, page, messages } = await visit(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const activity = button("最近活跃");
  const created = button("最新发布");
  const marked = async (option: Locator) => {
    const box = await option.boundingBox();
    assert.ok(box);
    const [edge, ...band] = await colorsAt(option, box.width - 28, 24);
    return band.some((pixel) => contrast(edge, pixel) >= 3);
  };
  await button("帖子排列").click();
  await activity.waitFor();
  assert.ok(await marked(activity));
  assert.equal(await marked(created), false);
  await created.click();
  await button("帖子排列").click();
  await created.waitFor();
  assert.ok(await marked(created));
  assert.equal(await marked(activity), false);
});
