import assert from "node:assert/strict";
import { test } from "node:test";
import { folder } from "../../src/drive.ts";
import { publish } from "../../src/posts.ts";
import { createSpace } from "../../src/spaces.ts";
import { trash } from "../../src/trash.ts";
import { opening, prose } from "../post-data.ts";
import { app, google, png, stored, upload } from "../provider.ts";
import { bootstrap } from "../site.ts";
import { capture, session, visit } from "./browser.ts";

// #102, #104. A lightbox or a Table row leads to the same original reply.
test("discussion order and focused reply survive Gallery and Table round trips", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  google(t);
  const head = await publish(env, member, {
    ...opening("留下光影和出处，方便对照。"),
    title: "冬日展陈",
  });
  const client = app(env, member);
  const request = { ...upload("海报.png", png), kind: "attachment", post: head.post };
  await client.post("begin", request);
  const file = await client.put(request.id, `bytes 0-${png.length - 1}/${png.length}`, png);
  const { handle } = await file.json<{ handle: string }>();
  const fromDrive = await stored(env, member, "场地.png", png);
  const id = crypto.randomUUID();
  const block = (type: string, data: unknown) => ({
    type,
    schemaVersion: 1,
    id: crypto.randomUUID(),
    data,
  });
  await publish(env, member, {
    ...opening(""),
    post: head.post,
    blocks: [
      prose("右侧窗边"),
      block("attachment", { handle, caption: "午后暖光", source: id }),
      block("reference", { kind: "file", target: fromDrive.file }),
      block("prose", [
        {
          kind: "paragraph",
          content: [{ kind: "web", label: "出处", url: "https://example.org/poster", id }],
        },
      ]),
    ],
  });
  await publish(env, member, { ...opening("纸张克重"), post: head.post });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("视图内排列").click();
  await button("最新在前").click();
  await button("画廊").click();
  await page.getByText(/1 条回复没有图片/).waitFor();
  await page.getByText("午后暖光", { exact: true }).waitFor();
  await page.getByRole("link", { name: "example.org" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "冬日展陈" }).count(), 1);
  // #104's compact mobile hierarchy. With a short author and a source,
  // avoid a separate full row for the second rendering of the same number.
  const photograph = page.getByRole("figure").filter({ hasText: "午后暖光" });
  const author = await photograph.getByRole("button", { name: "李文" }).boundingBox();
  const back = await photograph.getByRole("button", { name: "回到 #2" }).boundingBox();
  assert.ok(author && back && back.height >= 44 && Math.abs(author.y - back.y) < 2);
  await capture(page, "mobile-gallery");
  await button("预览海报.png").click();
  await page.getByRole("dialog").getByRole("button", { name: "下一张" }).click();
  await page.getByRole("dialog").getByRole("img", { name: "场地.png" }).waitFor();
  await button("回到 #2 讨论").click();
  const focus = page.locator("article:focus").filter({ hasText: "右侧窗边" });
  await focus.waitFor();
  assert.match(await button("视图内排列").innerText(), /最新在前/);
  await button("表格").click();
  await page.getByText("纸张克重", { exact: true }).waitFor();
  await page.getByRole("searchbox", { name: "筛选本帖回复" }).fill("example.org");
  await page.getByText("纸张克重", { exact: true }).waitFor({ state: "hidden" });
  await page.getByRole("link", { name: "场地.png" }).waitFor();
  await capture(page, "mobile-table");
  await button("回到 #2").click();
  await focus.waitFor();
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
});

// #107. All attachment kinds share the same destination picker, including ordinary downloads.
test("a discussion opens a packed image and can copy a document to the current Drive", async (t) => {
  const { page, env, messages } = await visit(t);
  const member = await bootstrap(env, messages);
  google(t);
  const client = app(env, member);
  async function attach(name: string, bytes: Uint8Array) {
    const request = { ...upload(name, bytes), kind: "attachment" };
    await client.post("begin", request);
    const response = await client.put(
      request.id,
      `bytes 0-${bytes.length - 1}/${bytes.length}`,
      bytes,
    );
    const { handle } = await response.json<{ handle: string }>();
    return { type: "attachment", id: crypto.randomUUID(), schemaVersion: 1, data: { handle } };
  }
  const first = await attach("平面.png", png);
  const photo = await attach("现场.png", png);
  const note = await attach("清单.txt", new TextEncoder().encode("hello"));
  const head = await publish(env, member, { ...opening(""), blocks: [first, photo, note] });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "预览现场.png" }).click();
  const preview = page.getByRole("dialog");
  await preview.getByRole("img").waitFor();
  assert.equal(await preview.getByRole("img").getAttribute("alt"), "现场.png");
  await page.keyboard.press("ArrowLeft");
  await preview.getByRole("img", { name: "平面.png" }).waitFor();
  await page.keyboard.press("Escape");
  await page
    .getByRole("group", { name: "清单.txt" })
    .getByRole("button", { name: "复制到网盘" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "确认复制" }).click();
  await page.getByRole("link", { name: "查看副本" }).click();
  await page.getByRole("button", { name: "预览清单.txt" }).waitFor();
});

// #107. Sharing inserts a Reference. It never grants permission to a second Space.
test("sharing preselects a Drive object and another readable Space can supply a second link", async (t) => {
  const { page, env, messages } = await visit(t);
  const member = await bootstrap(env, messages);
  const room = await createSpace(env, member, { name: "展厅勘察", private: true });
  await folder(env, member, { space: room.id, name: "现场记录" });
  await folder(env, member, { space: "commons", name: "公开展签" });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?tab=drive`);
  await page.getByRole("button", { name: "公开展签的操作" }).click();
  await page.getByRole("button", { name: "分享到帖子" }).click();
  const dialog = page.getByRole("dialog", { name: "发新帖" });
  await dialog.getByText("公开展签", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "插入网盘链接" }).click();
  const picker = page.getByRole("dialog", { name: "插入网盘链接" });
  await picker.getByRole("button", { name: "插入公开展签" }).waitFor();
  const deliver = Promise.withResolvers<void>();
  await page.route(
    "**/api/drive",
    async (route) => {
      await deliver.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await picker.getByLabel("所在空间").selectOption({ value: room.id });
    assert.equal(await picker.getByRole("button", { name: "插入公开展签" }).count(), 0);
  } finally {
    deliver.resolve();
  }
  await picker.getByRole("button", { name: "插入现场记录" }).click();
  await dialog.getByText(/链接不会授予/).waitFor();
  await dialog.getByRole("button", { name: "发布帖子" }).click();
  await page.getByRole("article").getByRole("link", { name: "公开展签" }).waitFor();
  await page.getByRole("article").getByRole("link", { name: "现场记录" }).click();
  await page
    .getByRole("navigation", { name: "当前位置" })
    .getByRole("link", { name: "现场记录" })
    .waitFor();
  await page.getByRole("heading", { name: "展厅勘察" }).waitFor();
});

// #104 and #107. Keep the source next to the correct photo across a retry.
test("Gallery opens photo capture and a retried upload keeps its explicit source", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const member = await bootstrap(env, messages);
  google(t, { interrupt: 0 });
  const head = await publish(env, member, opening("拍摄过程"));
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${head.post}&view=gallery`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").click();
  await button("撰写方式").click();
  assert.equal(await button("传图附来源").getAttribute("aria-pressed"), "true");
  await button("撰写方式").click();
  await page
    .getByLabel("添加图片", { exact: true })
    .setInputFiles({ name: "午后.png", mimeType: "image/png", buffer: Buffer.from(png) });
  await button("重试上传").waitFor();
  assert.equal(await button("发送回复").isEnabled(), false);
  await page.getByLabel("图片说明", { exact: true }).fill("门厅的光");
  await page.getByLabel("来源网址", { exact: true }).fill("https://photo.example.org/7");
  await capture(page, "mobile-capture");
  await button("重试上传").click();
  await page.getByRole("button", { name: "发送回复", disabled: false }).waitFor();
  const name = await page.getByText("午后.png", { exact: true }).boundingBox();
  const remove = await button("移除午后.png").boundingBox();
  assert.ok(
    name &&
      remove &&
      remove.height >= 44 &&
      name.y >= remove.y &&
      name.y < remove.y + remove.height,
  );
  await capture(page, "mobile-uploaded");
  await button("发送回复").click();
  await page.getByRole("link", { name: "photo.example.org" }).first().waitFor();
  await page.getByText("门厅的光", { exact: true }).waitFor();
  await button("讨论").click();
  await page.getByRole("article").filter({ hasText: "门厅的光" }).waitFor();
  assert.equal(await button("预览午后.png").count(), 1);
});

// #107. Exercise the browser's image policy, including a hypothetical future rich-text renderer.
// https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/img-src
test("a reading page blocks third-party images in the browser", async (t) => {
  const { env, page, messages } = await visit(t);
  const token = await bootstrap(env, messages);
  const head = await publish(env, token, opening("外链示例"));
  await session(page, env.ORIGIN, token);
  const url = "https://outside.invalid/example.png";
  let fetched = false;
  await page.route(url, async (route) => {
    fetched = true;
    await route.fulfill({ contentType: "image/png", body: Buffer.from(png) });
  });
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const body = page.getByRole("article").first();
  await body.waitFor();
  const loaded = await body.evaluate(
    (node, src) =>
      new Promise<boolean>((resolve) => {
        const photo = new Image();
        photo.onload = () => resolve(true);
        photo.onerror = () => resolve(false);
        node.appendChild(photo);
        photo.src = src;
      }),
    url,
  );
  assert.equal(fetched, false);
  assert.equal(loaded, false);
});

// #107. Keep hand-written links in prose. A generated source label belongs to the photo.
test("discussion shows one source host per paired photo without dropping authored links", async (t) => {
  const { env, messages, page } = await visit(t);
  const token = await bootstrap(env, messages);
  google(t);
  const client = app(env, token);
  const file = { ...upload("建筑.png", png), kind: "attachment" };
  await client.post("begin", file);
  const { handle } = await (await client.put(file.id, "bytes 0-67/68", png)).json<{
    handle: string;
  }>();
  const source = crypto.randomUUID();
  const heading = await publish(env, token, {
    ...opening(""),
    blocks: [
      {
        ...prose(""),
        data: [
          {
            kind: "paragraph",
            content: [
              {
                kind: "web",
                id: crypto.randomUUID(),
                label: "设计图",
                url: "https://example.org/plan",
              },
            ],
          },
        ],
      },
      { type: "attachment", id: crypto.randomUUID(), schemaVersion: 1, data: { handle, source } },
      {
        ...prose(""),
        data: [
          {
            kind: "paragraph",
            content: [
              { kind: "web", id: source, label: "example.org", url: "https://example.org/photo" },
            ],
          },
        ],
      },
    ],
  });
  await session(page, env.ORIGIN, token);
  await page.goto(`${env.ORIGIN}/?post=${heading.post}`);
  const entry = page.getByRole("article").first();
  await entry.getByRole("link", { name: "设计图" }).waitFor();
  assert.equal(await entry.getByRole("link", { name: "example.org" }).count(), 1);
  assert.equal(
    await entry.getByRole("link", { name: "example.org" }).getAttribute("href"),
    "https://example.org/photo",
  );
});

// #107 and ADR 0011. Correct a photo without re-uploading or overwriting history.
test("the author edits a paired caption and link and the earlier values remain in history", async (t) => {
  const { env, messages, page } = await visit(t);
  const owner = await bootstrap(env, messages);
  google(t);
  await session(page, env.ORIGIN, owner);
  await page.goto(env.ORIGIN);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("发新帖").click();
  await button("撰写方式").click();
  await button("传图附来源").click();
  await page
    .getByLabel("添加图片", { exact: true })
    .setInputFiles({ name: "入口.png", mimeType: "image/png", buffer: Buffer.from(png) });
  const caption = page.getByRole("textbox", { name: "图片说明" });
  const address = page.getByRole("textbox", { name: "来源网址" });
  await caption.fill("北侧");
  await address.fill("https://day.example.org/north");
  await button("发布帖子").click();
  await button("主帖操作").click();
  await button("编辑").click();
  await caption.waitFor();
  assert.equal(await caption.inputValue(), "北侧");
  assert.equal(await address.inputValue(), "https://day.example.org/north");
  await caption.fill("南侧");
  await address.fill("https://night.example.org/south");
  await button("保存修改").click();
  await page.getByText("南侧", { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "night.example.org" }).getAttribute("href"),
    "https://night.example.org/south",
  );
  assert.equal(await page.getByRole("link", { name: "day.example.org" }).count(), 0);
  await button("已编辑").click();
  const history = page.getByRole("dialog", { name: "编辑记录" });
  await history.getByText("北侧", { exact: true }).waitFor();
  await history.getByRole("link", { name: "day.example.org" }).waitFor();
});

// #104. An attachment retry stays in the composer even on first navigation.
test("mobile reply progress is a single line and resolves into the attachment", async (t) => {
  const { env, messages, page } = await visit(t, true);
  const owner = await bootstrap(env, messages);
  google(t, { interrupt: 0 });
  const head = await publish(env, owner, opening("资料收集"));
  await session(page, env.ORIGIN, owner);
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").click();
  await page
    .getByLabel("添加附件", { exact: true })
    .setInputFiles({ name: "预览.png", mimeType: "image/png", buffer: Buffer.from(png) });
  const retry = button("重试上传");
  await retry.waitFor();
  const bar = page.getByRole("progressbar", { name: "预览.png" });
  assert.equal((await bar.boundingBox())?.height, 1);
  await retry.tap();
  await bar.waitFor({ state: "detached" });
  assert.ok(await button("发送回复").isEnabled());
});

// #98 and #107. Eligible citations span the Post, even in a filtered view.
test("the citation picker in Gallery can reach a text-only reply", async (t) => {
  const { env, page, messages } = await visit(t);
  const lead = await bootstrap(env, messages);
  const root = await publish(env, lead, opening("展厅"));
  await publish(env, lead, { ...opening("请使用北门"), post: root.post });
  await session(page, env.ORIGIN, lead);
  await page.goto(`${env.ORIGIN}/?post=${root.post}&view=gallery`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").click();
  await button("撰写方式").click();
  await button("常规撰写").click();
  await button("# 帖内引用").click();
  await button("引用 #2").click();
  await button("发送回复").click();
  await page.getByText(/2 条回复没有图片/).waitFor();
  await button("讨论").click();
  await button("帖内引用 #2").click();
  await button("跳到 #2").click();
  await page.locator("article:focus").getByText("请使用北门", { exact: true }).waitFor();
});

// #104. Lifting the finger ends a tap, not the lifetime of its preview.
test("touch citation previews wait for the next deliberate action", async (t) => {
  const { env, messages, page } = await visit(t, true);
  const lead = await bootstrap(env, messages);
  const head = await publish(env, lead, opening("取景方案"));
  await publish(env, lead, {
    ...opening(""),
    post: head.post,
    blocks: [
      {
        id: crypto.randomUUID(),
        type: "prose",
        schemaVersion: 1,
        data: [{ kind: "paragraph", content: [{ kind: "citation", entry: head.entry }] }],
      },
    ],
  });
  await session(page, env.ORIGIN, lead);
  await page.clock.install();
  await page.goto(`${env.ORIGIN}/?post=${head.post}`);
  await page.getByRole("button", { name: "帖内引用 #1" }).tap();
  await page.clock.fastForward(1200);
  const jump = page.getByRole("button", { name: "跳到 #1" });
  assert.ok(await jump.isVisible());
  await jump.tap();
  await page.locator("article:focus").getByText("取景方案", { exact: true }).waitFor();
});

// #107 and https://playwright.dev/docs/api/class-route: lose a success after the server commits.
test("a lost publication response lets an unchanged photo and source retry once", async (t) => {
  const { page, env, messages } = await visit(t);
  const member = await bootstrap(env, messages);
  google(t);
  const { post } = await publish(env, member, opening("校样来源"));
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("写回复").click();
  await page
    .getByLabel("添加图片", { exact: true })
    .setInputFiles({ name: "暖光.png", mimeType: "image/png", buffer: Buffer.from(png) });
  await page.getByLabel("来源网址").fill("https://light.example.org/photo");
  await page.route(
    "**/api/publish",
    async (route) => {
      const response = await app(env, member).post("publish", route.request().postDataJSON());
      assert.ok(response.ok);
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await button("发送回复").click();
  await page.getByText(/网络连接中断/).waitFor();
  await button("发送回复").click();
  await button("发送回复").waitFor({ state: "detached" });
  await page.getByRole("link", { name: /light.example.org/ }).waitFor();
  assert.equal(await button("预览暖光.png").count(), 1);
});

// #107 and ADR 0019: a missing group anchor represents structure only in Discussion.
test("switching to Table ignores the unavailable anchor of a live reply group", async (t) => {
  const { env, page, messages } = await visit(t);
  const member = await bootstrap(env, messages);
  const { post } = await publish(env, member, opening("尺寸确认"));
  const anchor = await publish(env, member, { ...opening("临时意见"), post });
  await publish(env, member, { ...opening("保留的回复"), post, replyTo: anchor.entry });
  await trash(env, member, { kind: "entry", id: anchor.entry });
  await session(page, env.ORIGIN, member);
  await page.goto(`${env.ORIGIN}/?post=${post}&order=grouped`);
  await page.getByText("#2 · 此内容不可用", { exact: true }).waitFor();
  await page.getByRole("button", { name: "表格", exact: true }).click();
  await page.getByRole("button", { name: "回到 #3", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "回到 #2", exact: true }).count(), 0);
  await page.getByText("保留的回复", { exact: true }).waitFor();
});

// #104 Scheme A keeps short lightbox actions together. #107 also requires a download.
test("a short filename leaves one reachable row of photo actions at 375 px", async (t) => {
  const { page, env, messages } = await visit(t, true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const writer = await bootstrap(env, messages);
  google(t);
  const first = await stored(env, writer, "近景.png", png);
  const second = await stored(env, writer, "远景.png", png);
  const { post } = await publish(env, writer, opening("展厅的光线"));
  await publish(env, writer, {
    ...opening(""),
    post,
    blocks: [first, second].map(({ file }) => ({
      type: "reference",
      id: crypto.randomUUID(),
      schemaVersion: 1,
      data: { kind: "file", target: file },
    })),
  });
  await session(page, env.ORIGIN, writer);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  await page.getByRole("button", { name: "预览近景.png" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("img", { name: "近景.png" }).waitFor();
  const next = await dialog.getByRole("button", { name: "下一张" }).boundingBox();
  assert.ok(next && next.height >= 44);
  for (const name of ["下载原件", "回到 #2 讨论", "关闭"]) {
    const control = await dialog.getByText(name, { exact: true }).boundingBox();
    assert.ok(control && control.height >= 44 && Math.abs(control.y - next.y) < 2, name);
  }
});

// #107: a single photo is publishable. The list identifies it without opening the Post.
test("one untitled picture has a recognizable preview in the Space and my Posts", async (t) => {
  const { env, page, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const client = app(env, me);
  const request = { ...upload("渡口.png", png), kind: "attachment" };
  await client.post("begin", request);
  const result = await client.put(request.id, "bytes 0-67/68", png);
  const { handle } = await result.json<{ handle: string }>();
  await publish(env, me, {
    ...opening(""),
    blocks: [{ id: crypto.randomUUID(), schemaVersion: 1, type: "attachment", data: { handle } }],
  });
  await session(page, env.ORIGIN, me);
  const link = page.getByRole("main").getByRole("link", { name: /渡口\.png/ });
  for (const [path, context] of [
    ["/", "李文"],
    ["/me/posts", "广场"],
  ]) {
    await page.goto(env.ORIGIN + path);
    await link.waitFor();
    assert.match(await link.innerText(), new RegExp(context));
    const image = link.locator("img");
    await image.evaluate((el: HTMLImageElement) => el.decode());
    assert.ok(await image.isVisible());
  }
  await link.tap();
  const preview = page.getByRole("article").getByRole("button", { name: /预览渡口.png/ });
  const area = await preview.boundingBox();
  assert.ok(area && Math.abs(area.width - (375 - 16 * 2)) < 2, JSON.stringify(area));
});

// #104 and #107: a single photo in discussion is the content on a phone.
test("a solo discussion photo returns to its own reply", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const { post } = await publish(env, me, opening("船坞"));
  const client = app(env, me);
  const uploadPhoto = { ...upload("渡船.png", png), kind: "attachment", post };
  await client.post("begin", uploadPhoto);
  const result = await client.put(uploadPhoto.id, "bytes 0-67/68", png);
  const { handle } = await result.json<{ handle: string }>();
  await publish(env, me, {
    ...opening(""),
    post,
    blocks: [{ type: "attachment", schemaVersion: 1, id: crypto.randomUUID(), data: { handle } }],
  });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}`);
  const picture = page.getByRole("button", { name: "预览渡船.png" });
  await picture.tap();
  const back = page.getByRole("button", { name: "回到 #2 讨论" });
  assert.equal(await back.count(), 1);
  await back.tap();
  await page.locator("article:focus").getByText("#2", { exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
});

// #107: one address can identify a reply even when it contributes several photos.
test("a Gallery link focuses the first photo of the identified reply", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const { post } = await publish(env, me, opening("选片顺序"));
  const first = await stored(env, me, "早班.png", png);
  const second = await stored(env, me, "末班.png", png);
  const picture = (target: string) => ({
    type: "reference",
    id: crypto.randomUUID(),
    schemaVersion: 1,
    data: { kind: "file", target },
  });
  await publish(env, me, { ...opening(""), post, blocks: [picture(second.file)] });
  const { entry } = await publish(env, me, {
    ...opening(""),
    post,
    blocks: [picture(first.file), picture(second.file)],
  });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery&target=${entry}`);
  const expected = page
    .getByRole("figure")
    .filter({ has: page.getByRole("button", { name: "预览早班.png" }) });
  await expected.waitFor();
  await expected.and(page.locator(":focus-within")).waitFor({ timeout: 2200 });
  await expected.getByRole("button", { name: "回到 #3" }).tap();
  await page.getByRole("article").filter({ hasText: "#3" }).and(page.locator(":focus")).waitFor();
});

// #107: a short landscape viewer keeps all actions on screen without scrolling.
test("a landscape viewer leaves the bottom of every photo action reachable", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const { post } = await publish(env, me, opening("船舱取景"));
  const photos = [await stored(env, me, "门边.png", png), await stored(env, me, "窗边.png", png)];
  await publish(env, me, {
    ...opening(""),
    post,
    blocks: photos.map(({ file }) => ({
      type: "reference",
      id: crypto.randomUUID(),
      schemaVersion: 1,
      data: { kind: "file", target: file },
    })),
  });
  await session(page, env.ORIGIN, me);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${env.ORIGIN}/?post=${post}&view=gallery`);
  await page.getByRole("button", { name: "预览门边.png" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("link", { name: "下载原件" }).waitFor();
  await page.setViewportSize({ width: 600, height: 300 });
  for (const action of ["下一张", "下载原件", "回到 #2 讨论", "关闭"]) {
    const node = dialog.getByRole(action === "下载原件" ? "link" : "button", {
      name: action,
      exact: true,
    });
    assert.ok(
      await node.evaluate((el) => {
        const { x, width, bottom, height } = el.getBoundingClientRect();
        return height >= 44 && el.contains(document.elementFromPoint(x + width / 2, bottom - 1));
      }),
      action,
    );
  }
});

// #107: the Table has one accessible row per visible reply, independently of layout.
test("Table exposes the author, reply and return path on the same row", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const writer = await bootstrap(env, messages);
  const { post } = await publish(env, writer, opening("核对片尾"));
  await publish(env, writer, { ...opening("配乐确认"), post });
  await publish(env, writer, { ...opening("字幕再看一遍"), post });
  await session(page, env.ORIGIN, writer);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  await page.getByText("字幕再看一遍", { exact: true }).waitFor();
  const table = page.getByRole("table", { name: "本帖回复" });
  const row = table.getByRole("row").filter({ hasText: "字幕再看一遍" });
  assert.equal(await row.count(), 1);
  assert.match(await row.innerText(), /李文/);
  assert.doesNotMatch(await row.innerText(), /配乐确认/);
  await row.getByRole("button", { name: "回到 #3", exact: true }).tap();
  await page
    .getByRole("article")
    .filter({ hasText: "字幕再看一遍" })
    .and(page.locator(":focus"))
    .waitFor();
});

// #107: the author paired each image explicitly. Link order and equal hosts aren't pairings.
test("each photo keeps its explicit source in Table even for two links to the same host", async (t) => {
  const { page, env, messages } = await visit(t, true);
  const me = await bootstrap(env, messages);
  google(t);
  const { post } = await publish(env, me, opening("再看一组"));
  const client = app(env, me);
  const link = (part: string) => ({
    kind: "web",
    id: crypto.randomUUID(),
    label: "example.org",
    url: `https://example.org/${part}`,
  });
  const early = link("early"),
    late = link("late"),
    extra = link("notes");
  async function picture(name: string, source: string) {
    const request = { ...upload(name, png), kind: "attachment", post };
    await client.post("begin", request);
    const response = await client.put(request.id, `bytes 0-${png.length - 1}/${png.length}`, png);
    const { handle } = await response.json<{ handle: string }>();
    return {
      id: crypto.randomUUID(),
      type: "attachment",
      schemaVersion: 1,
      data: { handle, source },
    };
  }
  await publish(env, me, {
    ...opening(""),
    post,
    blocks: [
      await picture("晨.png", early.id),
      await picture("暮.png", late.id),
      { ...prose(""), data: [{ kind: "paragraph", content: [late, extra, early] }] },
    ],
  });
  await session(page, env.ORIGIN, me);
  await page.goto(`${env.ORIGIN}/?post=${post}&view=table`);
  const row = page.getByRole("row").filter({ hasText: "回到 #2" });
  await row.getByRole("button", { name: "预览晨.png" }).waitFor();
  for (const [name, url] of [
    ["晨.png", early.url],
    ["暮.png", late.url],
  ]) {
    const figure = row
      .getByRole("figure")
      .filter({ has: page.getByRole("button", { name: `预览${name}` }) });
    assert.equal(await figure.count(), 1);
    assert.equal(await figure.getByRole("link").getAttribute("href"), url);
    const source = row.getByRole("link", { name: `example.org，${name} 的来源`, exact: true });
    assert.equal(await source.count(), 1);
    assert.equal(await source.getAttribute("href"), url);
    assert.equal(await source.innerText(), "example.org");
  }
  const links = await row
    .getByRole("link")
    .evaluateAll((els) => els.map((el) => el.getAttribute("href")));
  assert.deepEqual(links.sort(), [early.url, late.url, extra.url].sort());
});
