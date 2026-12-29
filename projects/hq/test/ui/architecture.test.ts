import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { folder } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, follow, membership } from "../../src/spaces.ts";
import { opening } from "../post-data.ts";
import { app, google, png, upload } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { colorsAt, session, visit } from "./browser.ts";

test("profile and space textareas stay within their container and forbid horizontal resize", async (t) => {
  const { page, env, messages } = await visit(t);
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  for (const [path, openDialog] of [
    ["/me", false],
    ["/spaces", true],
  ] as const) {
    await page.goto(`${env.ORIGIN}${path}`);
    if (openDialog) await page.getByRole("button", { name: "创建空间" }).click();
    const field = page.getByLabel(/简介/);
    await field.waitFor();
    const check = await field.evaluate((el) => {
      const cs = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const parent = el.parentElement?.getBoundingClientRect();
      return {
        resize: cs.resize,
        overflows: parent ? box.right > parent.right + 0.5 : true,
      };
    });
    assert.equal(check.resize, "vertical", path);
    assert.equal(check.overflows, false, path);
  }
});

test("Post list displays the author's avatar consistent with directory and reading views", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  google(t);
  const client = app(env, owner);
  const file = { ...upload("头像.png", png), kind: "avatar" };
  await client.post("begin", file);
  await client.put(file.id, `bytes 0-${png.length - 1}/${png.length}`, png);
  await publish(env, owner, { ...opening("江岸试音"), title: "头班船记录" });
  await session(page, env.ORIGIN, owner);
  await page.goto(env.ORIGIN);
  const row = page.getByRole("link", { name: /头班船记录/ });
  await row.waitFor();
  const avatar = row.locator("img").first();
  await avatar.waitFor();
  const naturalWidth = await avatar.evaluate(async (el: HTMLImageElement) => {
    await el.decode();
    return el.naturalWidth;
  });
  assert.ok(naturalWidth > 0 && (await avatar.isVisible()));
});

test("Post to Drive preserves in-app return across layout switch and subfolder navigation", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const dir = await folder(env, owner, { space: "commons", name: "渡口与早市" });
  await folder(env, owner, { space: "commons", parent: dir.id, name: "早班船" });
  const head = await publish(env, owner, {
    ...opening("先看这组素材"),
    title: "挑照片",
    blocks: [
      {
        type: "reference",
        id: crypto.randomUUID(),
        schemaVersion: 1,
        data: { kind: "folder", target: dir.id },
      },
    ],
  });
  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("link", { name: "在网盘中打开渡口与早市" }).click();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("渡口与早市").waitFor();
  await page.getByRole("button", { name: "返回原帖" }).waitFor();
  await page.getByRole("button", { name: "网格" }).click();
  await page.getByRole("button", { name: "返回原帖" }).waitFor();
  await page.getByRole("link", { name: "早班船" }).click();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("早班船").waitFor();
  await page.getByRole("button", { name: "返回原帖" }).click();
  await page.getByRole("heading", { name: "挑照片" }).waitFor();
});

test("browser Back closes a folder-bound Drive dialog instead of submitting to the wrong parent", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  await folder(env, owner, { space: "commons", name: "渡口与早市" });
  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("link", { name: "渡口与早市" }).click();
  await page.getByRole("navigation", { name: "当前位置" }).getByText("渡口与早市").waitFor();
  await page.getByRole("button", { name: "新建文件夹" }).click();
  const dialog = page.getByRole("dialog", { name: "新建文件夹" });
  await dialog.waitFor();
  await page.goBack();
  await page.getByRole("link", { name: "渡口与早市" }).waitFor();
  assert.equal(await dialog.count(), 0);
});

test("Space switching keeps sheet width fixed and slow folder preview avoids collapse jump", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const quiet = await createSpace(env, owner, { name: "安静空间", private: true });
  const dir = await folder(env, owner, { space: "commons", name: "录音笔记" });
  await folder(env, owner, { space: "commons", parent: dir.id, name: "早班船" });
  for (let i = 1; i <= 18; i++) await publish(env, owner, opening(`记录第 ${i} 条`));
  const target = await publish(env, owner, {
    ...opening(""),
    blocks: [
      {
        type: "reference",
        id: crypto.randomUUID(),
        schemaVersion: 1,
        data: { kind: "folder", target: dir.id },
      },
    ],
  });
  await session(page, env.ORIGIN, owner);
  await page.goto(env.ORIGIN);
  await page.getByRole("link", { name: /记录第 18 条/ }).waitFor();
  const longWidth = (await page.getByRole("main").boundingBox())?.width;
  await page
    .getByRole("navigation", { name: "常用空间" })
    .getByRole("link", { name: "安静空间" })
    .click();
  assert.ok(quiet.id);
  await page.getByText("还没有帖子。").waitFor();
  const shortWidth = (await page.getByRole("main").boundingBox())?.width;
  assert.ok(
    longWidth && shortWidth && Math.abs(longWidth - shortWidth) < 0.5,
    JSON.stringify({ longWidth, shortWidth }),
  );

  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/drive",
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await page.goto(`${env.ORIGIN}/?post=${target.post}`);
    await page.getByRole("button", { name: "预览录音笔记" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("status", { name: "正在读取文件夹" }).waitFor({ timeout: 5000 });
    const loadingBox = await dialog.boundingBox();
    release.resolve();
    await dialog.getByText("早班船", { exact: true }).waitFor();
    const loadedBox = await dialog.boundingBox();
    assert.ok(
      loadingBox &&
        loadedBox &&
        Math.abs(loadingBox.width - loadedBox.width) < 1 &&
        Math.abs(loadingBox.height - loadedBox.height) <= 24,
      JSON.stringify({ loadingBox, loadedBox }),
    );
  } finally {
    release.resolve();
  }
});

test("revoking private Space access clears private names and drafts on immediate in-app navigation", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const peer = await colleague({ env, messages }, owner);
  const peerMe = (await home(env, peer)).me.id;
  const secret = await createSpace(env, owner, { name: "私密稿件", private: true });
  await membership(env, owner, { id: secret.id, member: peerMe, add: true });

  await session(page, env.ORIGIN, peer);
  await page.goto(`${env.ORIGIN}/s/${secret.id}`);
  await page.getByRole("button", { name: "发新帖" }).click();
  await page.getByRole("textbox", { name: /^标题/ }).fill("未发出的机密草稿");
  await page.getByRole("button", { name: "取消" }).click();
  const hadDraft = await page.evaluate(() =>
    Object.keys(localStorage).some((k) => k.startsWith("draft:")),
  );
  assert.equal(hadDraft, true);

  await membership(env, owner, { id: secret.id, member: peerMe, add: false });
  await page
    .getByRole("navigation", { name: "常用空间" })
    .getByRole("link", { name: "广场" })
    .click();
  await page.waitForFunction(
    () =>
      !(document.body.textContent ?? "").includes("私密稿件") &&
      !Object.keys(localStorage).some((k) => k.startsWith("draft:")),
    undefined,
    { timeout: 5000 },
  );
});

test("Personal settings controls show fine-pointer hover feedback without leaks", async (t) => {
  const { page, env, messages } = await visit(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await session(page, env.ORIGIN, await bootstrap(env, messages));
  await page.goto(`${env.ORIGIN}/me`);
  const targets = [
    page.locator(".appearance .choice").first(),
    page.getByRole("button", { name: "更换邮箱" }),
    page.getByRole("button", { name: "退出当前登录" }),
    page.locator("summary", { hasText: "访问与备份" }),
  ];
  for (const target of targets) {
    await target.waitFor();
    await page.mouse.move(0, 0);
    const before = await colorsAt(target, 4);
    await target.hover();
    const after = await colorsAt(target, 4);
    assert.notDeepEqual(after, before, await target.innerText());
  }
});

test("in-app links to the same Post stay synchronized after Post view switches", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const head = await publish(env, owner, { ...opening("第一段内容"), title: "视图同步测试" });
  const postUrl = `${env.ORIGIN}/?post=${head.post}`;
  await session(page, env.ORIGIN, owner);
  await page.goto(postUrl);
  await page.getByRole("button", { name: "画廊" }).click();
  await page.waitForURL((url) => url.searchParams.get("view") === "gallery");
  await page.evaluate((href) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = "回到同一帖子";
    document.querySelector("main")?.appendChild(a);
  }, postUrl);
  await page.getByRole("link", { name: "回到同一帖子" }).click();
  await page.getByRole("button", { name: "讨论", pressed: true }).waitFor();
});

test("slow download-only Drive preview avoids collapse jump and Drive list hover covers file metadata", async (t) => {
  const { page, env, messages } = await visit(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const owner = await bootstrap(env, messages);
  google(t);
  const client = app(env, owner);
  const bytes = Buffer.from("场记内容\n");
  const file = { ...upload("场记.txt", bytes), kind: "file", space: "commons" };
  await client.post("begin", file);
  await client.put(file.id, `bytes 0-${bytes.length - 1}/${bytes.length}`, bytes);

  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  const rowBtn = page.getByRole("button", { name: "预览场记.txt" });
  await rowBtn.waitFor();
  await rowBtn.hover();
  const hoverSpan = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".drive-list");
    const btn = document.querySelector<HTMLElement>(".drive-list .drive-name");
    const size = btn?.querySelector<HTMLElement>(".time");
    if (!list || !btn || !size) return null;
    const glideW = Number.parseFloat(list.style.getPropertyValue("--glide-width") || "0");
    return {
      glideW,
      btnW: btn.getBoundingClientRect().width,
      sizeInside: btn.contains(size),
    };
  });
  assert.ok(
    hoverSpan?.sizeInside && Math.abs(hoverSpan.btnW - hoverSpan.glideW) <= 1,
    JSON.stringify(hoverSpan),
  );

  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/links",
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await rowBtn.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("status").waitFor({ timeout: 5000 });
    const loadingBox = await dialog.boundingBox();
    release.resolve();
    await dialog.getByText("此格式暂不支持预览，请下载原件查看。").waitFor();
    const loadedBox = await dialog.boundingBox();
    assert.ok(
      loadingBox &&
        loadedBox &&
        Math.abs(loadingBox.width - loadedBox.width) < 1 &&
        Math.abs(loadingBox.height - loadedBox.height) <= 8,
      JSON.stringify({ loadingBox, loadedBox }),
    );
  } finally {
    release.resolve();
  }
});

test("mobile Post entry and photo action controls satisfy 44px touch targets without overflow", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const owner = await bootstrap(env, messages);
  google(t);
  const client = app(env, owner);
  const file = { ...upload("渡口.png", png), kind: "attachment", space: "commons" };
  await client.post("begin", file);
  const stored = (await (
    await client.put(file.id, `bytes 0-${png.length - 1}/${png.length}`, png)
  ).json()) as { handle: string };
  const head = await publish(env, owner, {
    ...opening("先看照片"),
    title: "移动端热区检查",
    blocks: [
      {
        type: "attachment",
        id: crypto.randomUUID(),
        schemaVersion: 1,
        data: { handle: stored.handle },
      },
    ],
  });
  await publish(env, owner, { ...opening("收到，明天见。"), post: head.post });

  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "回复", exact: true }).waitFor();
  const audit = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        ".entry-actions button, .copy-photo, .more:not(.whole)",
      ),
    ]
      .filter((el) => el.getBoundingClientRect().width > 0)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          name: el.getAttribute("aria-label") || el.textContent?.trim(),
          w: Math.round(r.width),
          h: Math.round(r.height),
        };
      });
    return { overflow, controls };
  });
  assert.equal(audit.overflow, 0, JSON.stringify(audit));
  assert.ok(audit.controls.length >= 4, JSON.stringify(audit));
  for (const c of audit.controls) {
    assert.ok(c.w >= 44 && c.h >= 44, JSON.stringify(c));
  }
});

test("continuous glide snaps without positional fly-in and clears on click", async (t) => {
  const { page, env, messages } = await visit(t);
  const owner = await bootstrap(env, messages);
  const room = await createSpace(env, owner, { name: "器材互助" });
  await follow(env, owner, { id: room.id, following: true });
  for (let i = 1; i <= 5; i++) await publish(env, owner, opening(`滑移测试第 ${i} 条`));
  await session(page, env.ORIGIN, owner);
  await page.goto(env.ORIGIN);
  await page.locator(".post-list a.post-link").nth(4).waitFor();

  await page.mouse.move(10, 10);
  await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".post-list");
    const started: string[] = [];
    (window as unknown as { __glideProps?: string[] }).__glideProps = started;
    list?.addEventListener("transitionstart", (event) => {
      if (event.pseudoElement === "::before") started.push(event.propertyName);
    });
  });
  const fifth = page.locator(".post-list a.post-link").nth(4);
  const box = await fifth.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(200);
  const firstEntryProps = await page.evaluate(
    () => (window as unknown as { __glideProps?: string[] }).__glideProps ?? [],
  );
  assert.equal(
    firstEntryProps.some((p) => p === "top" || p === "left" || p === "width" || p === "height"),
    false,
    JSON.stringify(firstEntryProps),
  );

  // Clicking an inactive rail link or switch button under reduced motion clears the glide highlight.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const railLink = page.locator(".rail nav a", { hasText: "器材互助" });
  const rbox = await railLink.boundingBox();
  assert.ok(rbox);
  await page.mouse.move(rbox.x + rbox.width / 2, rbox.y + rbox.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await railLink.and(page.locator('[aria-current="page"]')).waitFor();
  const railVisible = await page.evaluate(() =>
    document.querySelector<HTMLElement>(".rail nav")?.style.getPropertyValue("--glide-visible"),
  );
  assert.equal(railVisible, "");

  const driveTab = page.locator(".switch.glide-x button", { hasText: "网盘" });
  const sbox = await driveTab.boundingBox();
  assert.ok(sbox);
  await page.mouse.move(sbox.x + sbox.width / 2, sbox.y + sbox.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await driveTab.and(page.locator('[aria-pressed="true"]')).waitFor();
  const switchVisible = await page.evaluate(() =>
    document
      .querySelector<HTMLElement>(".switch.glide-x")
      ?.style.getPropertyValue("--glide-visible"),
  );
  assert.equal(switchVisible, "");
});

test("mobile Spaces, Space management, and Trash actions satisfy 44px touch targets", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const owner = await bootstrap(env, messages);
  const room = await createSpace(env, owner, { name: "冬日来信" });
  await follow(env, owner, { id: room.id, following: false });
  await session(page, env.ORIGIN, owner);

  await page.goto(`${env.ORIGIN}/spaces`);
  const followBtn = page.getByRole("button", { name: "关注", exact: true }).first();
  await followBtn.waitFor();
  const followBox = await followBtn.boundingBox();
  assert.ok(
    followBox && followBox.width >= 44 && followBox.height >= 44,
    JSON.stringify(followBox),
  );

  await page.goto(`${env.ORIGIN}/?tab=manage`);
  const trashLink = page.getByRole("link", { name: "回收站", exact: true });
  await trashLink.waitFor();
  const trashBox = await trashLink.boundingBox();
  assert.ok(trashBox && trashBox.width >= 44 && trashBox.height >= 44, JSON.stringify(trashBox));

  await trashLink.click();
  const manageLink = page.getByRole("link", { name: "管理", exact: true });
  await manageLink.waitFor();
  const manageBox = await manageLink.boundingBox();
  assert.ok(
    manageBox && manageBox.width >= 44 && manageBox.height >= 44,
    JSON.stringify(manageBox),
  );
});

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
  // Create a 400x120 wide PNG via Playwright canvas inside a helper or use browser canvas? Use simple SVG/PNG:
  // Generate a wide 400x120 PNG via offscreen canvas in page first, then upload through API.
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
