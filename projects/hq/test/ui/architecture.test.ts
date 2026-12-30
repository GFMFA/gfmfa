import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../../src/admission.ts";
import { folder } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { createSpace, follow, membership } from "../../src/spaces.ts";
import { attachmentBlock, opening, referenceBlock } from "../post-data.ts";
import { google, png, sendUpload, stored } from "../provider.ts";
import { bootstrap, colleague } from "../site.ts";
import { colorsAt, open, session, visit } from "./browser.ts";

test("profile and space textareas stay within their container and forbid horizontal resize", async (t) => {
  const { page, env } = await open(t);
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
  const { page, env, me: owner } = await open(t);
  google(t);
  await sendUpload(env, owner, "头像.png", png, { kind: "avatar" });
  await publish(env, owner, { ...opening("江岸试音"), title: "头班船记录" });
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
  const { page, env, me: owner } = await open(t);
  const dir = await folder(env, owner, { space: "commons", name: "渡口与早市" });
  await folder(env, owner, { space: "commons", parent: dir.id, name: "早班船" });
  const head = await publish(env, owner, {
    ...opening("先看这组素材"),
    title: "挑照片",
    blocks: [referenceBlock(dir.id, "folder")],
  });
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
  const { page, env, me: owner } = await open(t);
  await folder(env, owner, { space: "commons", name: "渡口与早市" });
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
  const { page, env, me: owner } = await open(t);
  const quiet = await createSpace(env, owner, { name: "安静空间", private: true });
  const dir = await folder(env, owner, { space: "commons", name: "录音笔记" });
  await folder(env, owner, { space: "commons", parent: dir.id, name: "早班船" });
  for (let i = 1; i <= 18; i++) await publish(env, owner, opening(`记录第 ${i} 条`));
  const target = await publish(env, owner, {
    ...opening(""),
    blocks: [referenceBlock(dir.id, "folder")],
  });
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
  const { page, env } = await open(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${env.ORIGIN}/me`);
  const targets = [
    page.locator(".appearance .choice").first(),
    page.getByRole("button", { name: "更换邮箱" }),
    page.getByRole("button", { name: "退出当前登录" }),
    page.getByRole("link", { name: "我的帖子" }),
  ];
  for (const target of targets) {
    await target.waitFor();
    await page.mouse.move(0, 0);
    const before = await colorsAt(target, 4);
    await target.hover();
    const after = await colorsAt(target, 4);
    assert.notDeepEqual(after, before, await target.innerText());
  }
  await page.goto(`${env.ORIGIN}/admin`);
  const summary = page.locator("summary", { hasText: /名额、有效期和备注/ });
  await summary.waitFor();
  await page.mouse.move(0, 0);
  const before = await colorsAt(summary, 4);
  await summary.hover();
  const after = await colorsAt(summary, 4);
  assert.notDeepEqual(after, before, await summary.innerText());
});

test("in-app links to the same Post stay synchronized after Post view switches", async (t) => {
  const { page, env, me: owner } = await open(t);
  const head = await publish(env, owner, { ...opening("第一段内容"), title: "视图同步测试" });
  const postUrl = `${env.ORIGIN}/?post=${head.post}`;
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
  const { page, env, me: owner } = await open(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  google(t);
  await stored(env, owner, "场记.txt", Buffer.from("场记内容\n"));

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

test("mobile Post, Spaces, management, and Trash controls satisfy 44px touch targets without overflow", async (t) => {
  const { page, env, me: owner } = await open(t, true);
  google(t);
  const { handle } = await sendUpload(env, owner, "渡口.png", png, { kind: "attachment" });
  const head = await publish(env, owner, {
    ...opening("先看照片"),
    title: "移动端热区检查",
    blocks: [attachmentBlock(handle)],
  });
  await publish(env, owner, { ...opening("收到，明天见。"), post: head.post });
  const room = await createSpace(env, owner, { name: "冬日来信" });
  await follow(env, owner, { id: room.id, following: false });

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
  for (const c of audit.controls) assert.ok(c.w >= 44 && c.h >= 44, JSON.stringify(c));

  const checkHit = async (locator: ReturnType<typeof page.getByRole>) => {
    await locator.waitFor();
    const box = await locator.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, JSON.stringify(box));
  };
  await page.goto(`${env.ORIGIN}/spaces`);
  await checkHit(page.getByRole("button", { name: "关注", exact: true }).first());
  await page.goto(`${env.ORIGIN}/?tab=manage`);
  const trashLink = page.getByRole("link", { name: "回收站", exact: true });
  await checkHit(trashLink);
  await trashLink.click();
  await checkHit(page.getByRole("link", { name: "管理", exact: true }));
});

test("continuous glide snaps without positional fly-in and clears on click", async (t) => {
  const { page, env, me: owner } = await open(t);
  const room = await createSpace(env, owner, { name: "器材互助" });
  await follow(env, owner, { id: room.id, following: true });
  for (let i = 1; i <= 5; i++) await publish(env, owner, opening(`滑移测试第 ${i} 条`));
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
  for (const [el, active, host] of [
    [page.locator(".rail nav a", { hasText: "器材互助" }), '[aria-current="page"]', ".rail nav"],
    [
      page.locator(".switch.glide-x button", { hasText: "网盘" }),
      '[aria-pressed="true"]',
      ".switch.glide-x",
    ],
  ] as const) {
    const b = await el.boundingBox();
    assert.ok(b);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await el.and(page.locator(active)).waitFor();
    assert.equal(
      await page.evaluate(
        (sel) =>
          document.querySelector<HTMLElement>(sel)?.style.getPropertyValue("--glide-visible"),
        host,
      ),
      "",
    );
  }
});

test("rail glide stays continuous across sibling gaps and top bar clears across empty center", async (t) => {
  const { page, env, me: owner } = await open(t);
  const s1 = await createSpace(env, owner, { name: "江岸采集" });
  const s2 = await createSpace(env, owner, { name: "器材互助" });
  await follow(env, owner, { id: s1.id, following: true });
  await follow(env, owner, { id: s2.id, following: true });
  await page.goto(env.ORIGIN);
  const firstLink = page.locator(".rail nav a", { hasText: "江岸采集" });
  const secondLink = page.locator(".rail nav a", { hasText: "器材互助" });
  await firstLink.waitFor();
  await secondLink.waitFor();

  const b1 = await firstLink.boundingBox();
  const b2 = await secondLink.boundingBox();
  assert.ok(b1 && b2);
  assert.ok(b2.y > b1.y + b1.height, "Expected vertical gap between sibling rail links");

  await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height / 2);
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>(".rail nav")?.dataset.glide === "move",
  );
  const top1 = await page.evaluate(() =>
    document.querySelector<HTMLElement>(".rail nav")?.style.getPropertyValue("--glide-top"),
  );

  // Move pointer into exact midpoint of the gap between sibling rail links.
  await page.mouse.move(b1.x + b1.width / 2, (b1.y + b1.height + b2.y) / 2);
  await page.waitForTimeout(60);
  const midState = await page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>(".rail nav");
    return {
      glide: nav?.dataset.glide,
      visible: nav?.style.getPropertyValue("--glide-visible"),
    };
  });
  assert.deepEqual(midState, { glide: "move", visible: "1" });

  // Enter second link; must remain in "move" mode (never reset to "snap") and update --glide-top.
  await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
  const nextState = await page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>(".rail nav");
    return {
      glide: nav?.dataset.glide,
      top: nav?.style.getPropertyValue("--glide-top"),
    };
  });
  assert.equal(nextState.glide, "move");
  assert.notEqual(nextState.top, top1);

  // Moving from 动态 into the wide empty center of .destinations must clear top-bar glide.
  const activityLink = page.locator(".destinations a.attention");
  const ab = await activityLink.boundingBox();
  const barBox = await page.locator(".destinations").boundingBox();
  assert.ok(ab && barBox);
  await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2);
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>(".destinations")?.dataset.glide === "move",
  );
  await page.mouse.move(barBox.x + barBox.width * 0.45, ab.y + ab.height / 2);
  await page.waitForTimeout(60);
  const topCleared = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".destinations");
    return {
      glide: bar?.dataset.glide ?? "",
      visible: bar?.style.getPropertyValue("--glide-visible") ?? "",
    };
  });
  assert.deepEqual(topCleared, { glide: "", visible: "" });

  // Only .sheet gets a View Transition name so .top and .rail never paint over the root diamond guides.
  const vtNames = await page.evaluate(() => {
    document.documentElement.dataset.transition = "lateral";
    const nameOf = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).viewTransitionName : null;
    };
    const names = {
      top: nameOf(".top"),
      rail: nameOf(".rail"),
      sheet: nameOf(".sheet"),
    };
    delete document.documentElement.dataset.transition;
    return names;
  });
  assert.deepEqual(vtNames, { top: "none", rail: "none", sheet: "hq-sheet" });
});

test("standalone UI links share rounded padded hover boxes and keep breadcrumb separator clear", async (t) => {
  const { page, env, me: owner } = await open(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dir = await folder(env, owner, { space: "commons", name: "渡口与早市" });
  const head = await publish(env, owner, { ...opening("正文"), title: "链接态检查" });

  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const backLink = page.locator(".post-head a");
  await backLink.waitFor();
  const backCheck = await (async () => {
    await page.mouse.move(0, 0);
    const before = await backLink.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        radius: Number.parseFloat(s.borderTopLeftRadius),
        pl: Number.parseFloat(s.paddingLeft),
        pr: Number.parseFloat(s.paddingRight),
        bg: s.backgroundColor,
      };
    });
    await backLink.hover();
    const afterBg = await backLink.evaluate((el) => getComputedStyle(el).backgroundColor);
    return { ...before, afterBg };
  })();
  assert.ok(backCheck.radius >= 3, JSON.stringify(backCheck));
  assert.ok(backCheck.pl > 0 && backCheck.pr > 0, JSON.stringify(backCheck));
  assert.notEqual(backCheck.afterBg, backCheck.bg, JSON.stringify(backCheck));

  await page.goto(`${env.ORIGIN}/?tab=drive&folder=${dir.id}`);
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 844 });
    const homeCrumb = page.locator(".location .crumbs > a").first();
    await homeCrumb.waitFor();
    const check = await page.evaluate(() => {
      const crumb = document.querySelector<HTMLElement>(".location .crumbs > a");
      const sep = document.querySelector<HTMLElement>(
        '.location .crumbs > span > [aria-hidden="true"]',
      );
      if (!crumb || !sep) return null;
      const s = getComputedStyle(crumb);
      const cb = crumb.getBoundingClientRect();
      const sb = sep.getBoundingClientRect();
      return {
        radius: Number.parseFloat(s.borderTopLeftRadius),
        pl: Number.parseFloat(s.paddingLeft),
        pr: Number.parseFloat(s.paddingRight),
        bg: s.backgroundColor,
        overlap: cb.right > sb.left + 0.5,
      };
    });
    assert.ok(check, `width=${width}`);
    assert.ok(check.radius >= 3 && check.pl > 0 && check.pr > 0, JSON.stringify({ width, check }));
    assert.equal(check.overlap, false, JSON.stringify({ width, check }));
    if (width === 1440) {
      await page.mouse.move(0, 0);
      await homeCrumb.hover();
      const afterBg = await homeCrumb.evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.notEqual(afterBg, check.bg, JSON.stringify({ afterBg, beforeBg: check.bg }));
    }
  }
});

test("Drive popover menu, sort OptionMenu, and theme choices glide continuously without breaking fixed layout", async (t) => {
  const { page, env, me: owner } = await open(t);
  google(t);
  await stored(env, owner, "场记.txt", Buffer.from("场记内容\n"));

  // 1. Drive ... popover menu (exact scenario with divider gap before destructive item)
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "场记.txt的操作" }).click();
  const driveMenu = page.locator(".popover:popover-open");
  await driveMenu.waitFor();
  assert.equal(await driveMenu.evaluate((el) => getComputedStyle(el).position), "fixed");
  const shareBtn = driveMenu.getByRole("button", { name: "分享到帖子" });
  const eraseBtn = driveMenu.getByRole("button", { name: "立即永久删除" });
  const sb = await shareBtn.boundingBox();
  const eb = await eraseBtn.boundingBox();
  assert.ok(sb && eb);
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>(".popover:popover-open")?.dataset.glide === "move",
  );
  const topShare = await driveMenu.evaluate((el) => el.style.getPropertyValue("--glide-top"));
  // Move onto destructive item across the divider gap; must stay in "move" mode.
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2);
  const eraseState = await driveMenu.evaluate((el) => ({
    glide: el.dataset.glide,
    visible: el.style.getPropertyValue("--glide-visible"),
    top: el.style.getPropertyValue("--glide-top"),
  }));
  assert.equal(eraseState.glide, "move");
  assert.equal(eraseState.visible, "1");
  assert.notEqual(eraseState.top, topShare);

  // Closing and reopening clears stale glide coordinates.
  await page.keyboard.press("Escape");
  await driveMenu.waitFor({ state: "detached" }).catch(() => {});
  await page.getByRole("button", { name: "场记.txt的操作" }).click();
  await driveMenu.waitFor();
  assert.equal(await driveMenu.evaluate((el) => el.style.getPropertyValue("--glide-visible")), "");
  await page.keyboard.press("Escape");

  // 2. Sort OptionMenu popover
  await page.goto(env.ORIGIN);
  await page.getByRole("button", { name: "帖子排列" }).click();
  const sortMenu = page.locator(".popover:popover-open");
  await sortMenu.waitFor();
  const opt1 = sortMenu.getByRole("button", { name: "最近活跃" });
  const opt2 = sortMenu.getByRole("button", { name: "最新发布" });
  const o1 = await opt1.boundingBox();
  const o2 = await opt2.boundingBox();
  assert.ok(o1 && o2);
  await page.mouse.move(o1.x + o1.width / 2, o1.y + o1.height / 2);
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>(".popover:popover-open")?.dataset.glide === "move",
  );
  const top1 = await sortMenu.evaluate((el) => el.style.getPropertyValue("--glide-top"));
  await page.mouse.move(o2.x + o2.width / 2, o2.y + o2.height / 2);
  assert.equal(await sortMenu.evaluate((el) => el.dataset.glide), "move");
  assert.notEqual(await sortMenu.evaluate((el) => el.style.getPropertyValue("--glide-top")), top1);
  await page.keyboard.press("Escape");

  // 3. Personal theme radio choice group (.appearance .glide-x)
  await page.goto(`${env.ORIGIN}/me`);
  const themeGroup = page.locator(".appearance .glide-x");
  const c1 = themeGroup.locator(".choice").nth(0);
  const c2 = themeGroup.locator(".choice").nth(2);
  await c1.waitFor();
  const cb1 = await c1.boundingBox();
  const cb2 = await c2.boundingBox();
  assert.ok(cb1 && cb2);
  await page.mouse.move(cb1.x + cb1.width / 2, cb1.y + cb1.height / 2);
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>(".appearance .glide-x")?.dataset.glide === "move",
  );
  const left1 = await themeGroup.evaluate((el) => el.style.getPropertyValue("--glide-left"));
  await page.mouse.move(cb2.x + cb2.width / 2, cb2.y + cb2.height / 2);
  assert.equal(await themeGroup.evaluate((el) => el.dataset.glide), "move");
  assert.notEqual(
    await themeGroup.evaluate((el) => el.style.getPropertyValue("--glide-left")),
    left1,
  );
});
