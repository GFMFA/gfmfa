import assert from "node:assert/strict";
import { test } from "node:test";
import { folder } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { createSpace } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { app, google, upload } from "../provider.ts";
import { bootstrap } from "../site.ts";
import { session, visit } from "./browser.ts";

test("mobile top bar aligns with sheet, renders avatar identity, and decouples visual chrome from 44px touch targets", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await page.setViewportSize({ width: 390, height: 844 });
  const owner = await bootstrap(env, messages);
  await session(page, env.ORIGIN, owner);
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "发新帖" }).waitFor();

  const layout = await page.evaluate(() => {
    const sheet = document.querySelector<HTMLElement>(".sheet")?.getBoundingClientRect();
    const avatar = document
      .querySelector<HTMLElement>(".top .personal-avatar .portrait")
      ?.getBoundingClientRect();
    const personal = document.querySelector<HTMLElement>(".top .personal")?.getBoundingClientRect();
    const nameEl = document.querySelector<HTMLElement>(".top .personal-name");
    const postBtn = document.querySelector<HTMLElement>(".space-title button.primary");
    const nameHidden = nameEl ? getComputedStyle(nameEl).display === "none" : false;
    const postRect = postBtn?.getBoundingClientRect();
    const before = postBtn ? getComputedStyle(postBtn, "::before") : null;
    const paintedH =
      postRect && before
        ? postRect.height -
          Number.parseFloat(before.top || "0") -
          Number.parseFloat(before.bottom || "0")
        : 0;
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      nameHidden,
      avatarW: avatar ? Math.round(avatar.width) : 0,
      avatarRightGapToSheet:
        sheet && avatar ? Math.round(Math.abs(sheet.right - avatar.right)) : 99,
      personalW: personal ? Math.round(personal.width) : 0,
      personalH: personal ? Math.round(personal.height) : 0,
      postHitH: postRect ? Math.round(postRect.height) : 0,
      postPaintedH: Math.round(paintedH),
    };
  });
  assert.equal(layout.overflow, 0, JSON.stringify(layout));
  assert.equal(layout.nameHidden, true, JSON.stringify(layout));
  assert.ok(layout.avatarW >= 24 && layout.avatarRightGapToSheet <= 8, JSON.stringify(layout));
  assert.ok(layout.personalW >= 44 && layout.personalH >= 44, JSON.stringify(layout));
  assert.ok(
    layout.postHitH >= 44 && layout.postPaintedH >= 30 && layout.postPaintedH <= 34,
    JSON.stringify(layout),
  );
});

test("draft preview renders 1:1 Entry chrome with member identity, reply context, and bordered footer", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const head = await publish(env, owner, { ...opening("先看一眼主帖"), title: "预览校验" });
  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "写回复" }).click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("这是一段预览正文。");
  await page.getByRole("button", { name: "预览", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "预览", exact: true });
  await dialog.waitFor();
  const details = await dialog.evaluate((el) => {
    const bar = el.querySelector<HTMLElement>(".draft-preview-bar");
    const avatar = el.querySelector<HTMLElement>(".draft-entry .portrait");
    const seq = el.querySelector<HTMLElement>(".draft-entry .sequence");
    const closeBtn = el.querySelector<HTMLElement>(".draft-preview-close");
    return {
      barText: bar?.textContent?.trim(),
      hasAvatar: !!avatar && avatar.getBoundingClientRect().width >= 20,
      seqText: seq?.textContent?.trim(),
      closeHasBorder:
        !!closeBtn && Number.parseFloat(getComputedStyle(closeBtn).borderTopWidth) >= 1,
    };
  });
  assert.match(details.barText ?? "", /预览.*广场.*全员可见/s);
  assert.equal(details.hasAvatar, true, JSON.stringify(details));
  assert.equal(details.seqText, "预览", JSON.stringify(details));
  assert.equal(details.closeHasBorder, true, JSON.stringify(details));
});

test("desktop Post replies use hanging Avatar-Gutter, 2:1 spacing rhythm, and natural single-image aspect ratio", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  google(t);
  await session(page, env.ORIGIN, owner);
  await page.goto(env.ORIGIN);
  const wideBytes = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 400;
    c.height = 120;
    const ctx = c.getContext("2d");
    if (!ctx) return [];
    ctx.fillStyle = "#1947b5";
    ctx.fillRect(0, 0, 400, 120);
    const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/png"));
    return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : [];
  });
  const widePng = Buffer.from(wideBytes);
  const client = app(env, owner);
  const file = { ...upload("横幅.png", widePng), kind: "attachment", space: "commons" };
  await client.post("begin", file);
  const stored = (await (
    await client.put(file.id, `bytes 0-${widePng.length - 1}/${widePng.length}`, widePng)
  ).json()) as { handle: string };
  const head = await publish(env, owner, {
    ...opening("主帖首段说明。"),
    title: "排版层级校验",
    blocks: [
      ...opening("主帖首段说明。").blocks,
      {
        type: "attachment",
        id: crypto.randomUUID(),
        schemaVersion: 1,
        data: { handle: stored.handle },
      },
    ],
  });
  await publish(env, owner, { ...opening("第一条回复内容。"), post: head.post });
  await publish(env, owner, { ...opening("第二条回复内容。"), post: head.post });

  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const img = page.locator("article.opening .photo-card img").first();
  await img.waitFor();
  await img.evaluate((el: HTMLImageElement) => el.decode());
  await page.waitForFunction(
    () => !document.querySelector("article.opening .photo-card img")?.hasAttribute("data-pending"),
  );

  const metrics = await page.evaluate(() => {
    const openingEl = document.querySelector<HTMLElement>("article.opening");
    const replyEl = document.querySelector<HTMLElement>("article.reply");
    const openingProse = openingEl?.querySelector<HTMLElement>(".prose");
    const replyProse = replyEl?.querySelector<HTMLElement>(".prose");
    const replyAvatarEl = replyEl?.querySelector<HTMLElement>(".byline .portrait");
    const picEl = openingEl?.querySelector<HTMLElement>(".photo-card .picture");
    if (!openingEl || !replyEl || !openingProse || !replyProse || !replyAvatarEl || !picEl) {
      return null;
    }
    const openingBody = openingProse.getBoundingClientRect();
    const replyBody = replyProse.getBoundingClientRect();
    const replyAvatar = replyAvatarEl.getBoundingClientRect();
    const pic = picEl.getBoundingClientRect();
    const replyPadTop = Number.parseFloat(getComputedStyle(replyEl).paddingTop);
    const proseMarginTop = Number.parseFloat(getComputedStyle(replyProse).marginTop);
    return {
      gutterLeftOfBody: replyAvatar.right <= replyBody.left - 6,
      replyIndentedFromOpening: replyBody.left - openingBody.left >= 36,
      ratio: Number((pic.width / pic.height).toFixed(2)),
      replyPadTop,
      proseMarginTop,
    };
  });
  assert.ok(metrics);
  assert.equal(metrics.gutterLeftOfBody, true, JSON.stringify(metrics));
  assert.equal(metrics.replyIndentedFromOpening, true, JSON.stringify(metrics));
  assert.ok(metrics.ratio > 2.5, `Expected wide natural ratio, got ${JSON.stringify(metrics)}`);
  assert.ok(metrics.replyPadTop >= metrics.proseMarginTop * 2, JSON.stringify(metrics));
});

test("Trash and My Posts share unified sub-page breadcrumb, empty-state, and back-link grammar", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  await session(page, env.ORIGIN, owner);

  await page.goto(`${env.ORIGIN}/?tab=manage&trash=1`);
  const crumbs = page.getByRole("navigation", { name: "当前位置" });
  await crumbs.getByText("回收站").waitFor();
  const crumbStyle = await crumbs
    .getByRole("link", { name: "管理", exact: true })
    .evaluate((el) => {
      const cs = getComputedStyle(el);
      const loc = el.closest(".location");
      return {
        underline: cs.textDecorationLine,
        top: loc ? getComputedStyle(loc).paddingTop : "0px",
      };
    });
  assert.equal(crumbStyle.underline, "none", JSON.stringify(crumbStyle));
  assert.ok(Number.parseFloat(crumbStyle.top) >= 8, JSON.stringify(crumbStyle));

  const backManage = page.getByRole("link", { name: "返回管理", exact: true });
  await backManage.waitFor();
  await backManage.click();
  await page.getByRole("heading", { name: "空间概况" }).waitFor();

  await page.goto(`${env.ORIGIN}/me/posts`);
  const backProfile = page.getByRole("link", { name: "个人资料", exact: true });
  await backProfile.waitFor();
  await backProfile.click();
  await page.getByRole("heading", { name: "个人资料" }).waitFor();
});

test("mobile secondary controls paint one 32px border without double borders, and Drive breadcrumbs do not overlap", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await page.setViewportSize({ width: 390, height: 844 });
  const owner = await bootstrap(env, messages);
  const room = await createSpace(env, owner, { name: "器材互助" });
  const dir = await folder(env, owner, { space: room.id, name: "渡口与早市" });
  await session(page, env.ORIGIN, owner);

  const checkSingleBorder = async (selector: string) => {
    const info = await page
      .locator(selector)
      .first()
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        const before = getComputedStyle(el, "::before");
        const r = el.getBoundingClientRect();
        return {
          h: Math.round(r.height),
          outerBorderColor: cs.borderTopColor,
          beforeBorderWidth: Number.parseFloat(before.borderTopWidth || "0"),
          beforeTop: Number.parseFloat(before.top || "0"),
          beforeBottom: Number.parseFloat(before.bottom || "0"),
        };
      });
    assert.ok(info.h >= 44, JSON.stringify({ selector, info }));
    assert.equal(info.outerBorderColor, "rgba(0, 0, 0, 0)", JSON.stringify({ selector, info }));
    assert.ok(
      info.beforeBorderWidth >= 1 && info.beforeTop >= 5 && info.beforeBottom >= 5,
      JSON.stringify({ selector, info }),
    );
  };

  await page.goto(`${env.ORIGIN}/me`);
  await page.locator(".sign-outs button").first().waitFor();
  await checkSingleBorder(".sign-outs button");

  await page.goto(`${env.ORIGIN}/s/${room.id}?tab=manage`);
  await page.locator(".space-actions button").first().waitFor();
  await checkSingleBorder(".space-actions button");

  await page.goto(`${env.ORIGIN}/`);
  await page.getByRole("button", { name: "发新帖" }).click();
  await page.getByRole("textbox", { name: "正文", exact: true }).fill("移动端单边框校验");
  await checkSingleBorder("dialog button.end:has(+ .primary)");
  await page.getByRole("button", { name: "预览", exact: true }).click();
  const previewDlg = page.getByRole("dialog", { name: "预览", exact: true });
  await previewDlg.waitFor();
  await previewDlg.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await checkSingleBorder(".draft-preview-close");

  await page.goto(`${env.ORIGIN}/s/${room.id}?tab=drive&folder=${dir.id}`);
  await page.getByRole("link", { name: "渡口与早市" }).waitFor();
  const crumbBoxes = await page.evaluate(() => {
    const kids = Array.from(document.querySelectorAll<HTMLElement>(".location .crumbs > *"));
    return kids.map((el) => {
      const r = el.getBoundingClientRect();
      return { text: el.textContent?.trim(), x: r.x, right: r.right, w: r.width, h: r.height };
    });
  });
  assert.equal(crumbBoxes.length, 2, JSON.stringify(crumbBoxes));
  assert.ok(crumbBoxes[0].w >= 44 && crumbBoxes[0].h >= 44, JSON.stringify(crumbBoxes));
  assert.ok(crumbBoxes[1].x >= crumbBoxes[0].right, JSON.stringify(crumbBoxes));
});

test("editing a reply preserves reply-to context in DraftPreview and extreme single images stay unletterboxed and compact", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  google(t);
  const head = await publish(env, owner, { ...opening("主帖内容"), title: "编辑回复预览" });
  const firstReply = await publish(env, owner, { ...opening("被回复的内容"), post: head.post });
  await publish(env, owner, {
    ...opening("这是一条带回复关系的回复"),
    post: head.post,
    replyTo: firstReply.entry,
  });
  await session(page, env.ORIGIN, owner);

  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const third = page.locator("article.reply").nth(1);
  await third.waitFor();
  await third.locator(".entry-actions .more").click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await third.getByRole("button", { name: "预览", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: "预览", exact: true });
  await dlg.waitFor();
  const relText = await dlg.locator(".relation").textContent();
  assert.match(relText ?? "", /回复.*#2/);
  await page.keyboard.press("Escape");
  await third.getByRole("button", { name: "取消", exact: true }).click();

  await page.getByRole("button", { name: "写回复" }).click();
  await page.getByRole("textbox", { name: "正文", exact: true }).waitFor();
  const makePng = (w: number, h: number) =>
    page.evaluate(
      async ({ width, height }) => {
        const c = document.createElement("canvas");
        c.width = width;
        c.height = height;
        const ctx = c.getContext("2d");
        if (!ctx) return [];
        ctx.fillStyle = "#1947b5";
        ctx.fillRect(0, 0, width, height);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
        return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : [];
      },
      { width: w, height: h },
    );
  const wideBuf = Buffer.from(await makePng(800, 80));
  await page.getByLabel("添加附件", { exact: true }).setInputFiles({
    name: "横幅.png",
    mimeType: "image/png",
    buffer: wideBuf,
  });
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await dlg.waitFor();
  const wideBox = await dlg.evaluate((el) => {
    const pic = el.querySelector<HTMLElement>(".photo-card .picture")?.getBoundingClientRect();
    const img = el.querySelector<HTMLElement>(".photo-card .picture img")?.getBoundingClientRect();
    return { picH: pic?.height ?? 0, imgH: img?.height ?? 0 };
  });
  assert.ok(wideBox.imgH > 0 && wideBox.picH <= wideBox.imgH + 4, JSON.stringify(wideBox));
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "移除横幅.png" }).click();
  const tallBuf = Buffer.from(await makePng(180, 900));
  await page.getByLabel("添加附件", { exact: true }).setInputFiles({
    name: "一条非常长非常长的竖版长图测试文件名用来检测卡片宽度对齐.png",
    mimeType: "image/png",
    buffer: tallBuf,
  });
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await dlg.waitFor();
  await dlg.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const tallBox = await dlg.evaluate((el) => {
    const card = el.querySelector<HTMLElement>(".photo-card")?.getBoundingClientRect();
    return { cardW: card ? Math.round(card.width) : 0 };
  });
  assert.ok(tallBox.cardW >= 238 && tallBox.cardW <= 260, JSON.stringify(tallBox));
});

test("narrow desktop hover keeps decoupled buttons single-bordered and aligns switch glide height to 32px", async (t) => {
  const { page, env, messages } = await visit(t);
  await page.setViewportSize({ width: 700, height: 900 });
  const owner = await bootstrap(env, messages);
  const room = await createSpace(env, owner, { name: "器材互助" });
  await session(page, env.ORIGIN, owner);

  await page.goto(`${env.ORIGIN}/s/${room.id}?tab=manage`);
  const action = page.locator(".space-actions button").first();
  await action.waitFor();
  await action.hover();
  const hovered = await action.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { outerBorder: cs.borderTopColor, outerBg: cs.backgroundColor };
  });
  assert.equal(hovered.outerBorder, "rgba(0, 0, 0, 0)", JSON.stringify(hovered));
  assert.equal(hovered.outerBg, "rgba(0, 0, 0, 0)", JSON.stringify(hovered));

  await page.goto(`${env.ORIGIN}/`);
  await page.locator(".switch.glide-x button", { hasText: "网盘" }).hover();
  const glide = await page.evaluate(() => {
    const sw = document.querySelector<HTMLElement>(".switch.glide-x");
    const pill = sw?.querySelector<HTMLElement>("i");
    const before = sw ? getComputedStyle(sw, "::before") : null;
    return {
      pillH: pill ? Math.round(pill.getBoundingClientRect().height) : 0,
      glideH: before ? Math.round(Number.parseFloat(before.height)) : 0,
    };
  });
  assert.equal(glide.glideH, glide.pillH, JSON.stringify(glide));
});
