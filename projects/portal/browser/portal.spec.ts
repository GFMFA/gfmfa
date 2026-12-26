import { test as base, expect, type Page } from "@playwright/test";
import { githubPhotos, markdownReferences } from "./references.ts";

async function control(
  page: Page,
  action: "reset" | "drop" | "repair" | "warning" | "expire-cooldown" | "fail-batch",
) {
  const response = await page.request.post("/__test/" + action, {
    headers: { "x-portal-test": "1" },
  });
  expect(response.status()).toBe(204);
}

const owner = "owner@example.test";

async function requestCode(page: Page, email: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await page.getByLabel("Verification code").waitFor();
}

async function sendCode(page: Page, email = owner) {
  await requestCode(page, email);
  const message = await (await page.request.get("/mailbox")).json();
  expect(message.to).toBe(email);
  expect(message.subject).toMatch(/^\d{6} /);
  return { code: message.subject.slice(0, 6), url: new URL(message.text.split(" ").at(-1)) };
}

async function start(page: Page, captureLogin = false) {
  await control(page, "reset");
  await page.goto("/");
  if (captureLogin && process.env.PORTAL_TEST_OUTPUT) {
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.getByLabel("Email", { exact: true }).waitFor();
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/login-1280.png`,
      animations: "disabled",
    });
  }
  return sendCode(page);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: /Alex/ }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email", { exact: true }).waitFor();
}

async function followEmail(page: Page, url: URL) {
  const params = new URLSearchParams(url.hash.slice(1));
  expect(params.get("email")).toBe(owner);
  expect(params.get("link")).toBeTruthy();
  await expect(page).toHaveURL("/");
  await page.evaluate((hash) => {
    location.hash = hash;
  }, url.hash);
}

async function activate(page: Page) {
  await page.getByLabel("Nickname").fill("Alex");
  await page.getByLabel("Real name").fill("Alex Example");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByText("Planning our winter exhibition").waitFor();
}

base(
  "first admin can complete activation with the same code after a missing profile",
  async ({ page }) => {
    const { code } = await start(page, true);
    await page.getByLabel("Verification code").fill(code);
    const verification = page.waitForResponse("**/auth/verify");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    expect((await verification).status()).toBe(400);
    await expect(page.locator(".error")).toContainText("Check the required fields");
    await expect(page.getByLabel("Verification code")).toHaveValue(code);
    await activate(page);
  },
);

base("same-tab activation link requires both names instead of a code", async ({ page }) => {
  const { url } = await start(page);
  expect(new URLSearchParams(url.hash.slice(1)).has("mode")).toBe(false);
  await page.getByRole("button", { name: "Start over" }).click();
  await requestCode(page, "other@example.test");
  await page.getByLabel("Nickname").fill("Other");
  await followEmail(page, url);
  await expect(page.getByText(owner, { exact: true })).toBeVisible();
  await expect(page.getByLabel("Nickname")).toHaveValue("");
  await expect(page.getByLabel("Nickname")).toHaveJSProperty("required", true);
  await expect(page.getByLabel("Real name")).toHaveJSProperty("required", true);
  await expect(page.getByLabel("Verification code")).toHaveCount(0);
  await activate(page);
  await expect(page).toHaveURL("/");
});

const test = base.extend({
  page: async ({ page }, use) => {
    const { code } = await start(page);
    await page.getByLabel("Verification code").fill(code);
    await activate(page);
    await use(page);
  },
});

test("same-tab login link signs in a returning Member automatically", async ({ page }) => {
  await signOut(page);
  await control(page, "expire-cooldown");
  const { url } = await sendCode(page);
  expect(new URLSearchParams(url.hash.slice(1)).get("mode")).toBe("login");
  await page.getByRole("button", { name: "Start over" }).click();
  await page.getByLabel("Email", { exact: true }).waitFor();
  await followEmail(page, url);
  await expect(page.getByRole("button", { name: /Alex/ })).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("a returning Member can sign in with just a six-digit code", async ({ page }) => {
  await signOut(page);
  await control(page, "expire-cooldown");
  const { code } = await sendCode(page);
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: /Alex/ })).toBeVisible();
});

test("an Invite link requires the Member to supply both names", async ({ page }) => {
  await page.getByRole("navigation").getByText("Members").click();
  await page.getByText("Invite members").click();
  await expect(page.getByLabel("Real name")).toHaveCount(0);
  await page.getByRole("button", { name: "Create invite" }).click();
  const invite = await page.locator("input[readonly]").inputValue();
  await signOut(page);
  await page.goto(invite);
  const { code } = await sendCode(page, "guest@example.test");
  await expect(page.getByLabel("Nickname")).toHaveJSProperty("required", true);
  await expect(page.getByLabel("Real name")).toHaveJSProperty("required", true);
  await page.getByLabel("Verification code").fill(code);
  await activate(page);
});

async function submit(page: Page, button: string) {
  const pending = page.waitForRequest((r) => r.method() === "POST");
  await page.locator('button[type="submit"]').filter({ hasText: button }).click();
  const { requestId } = (await pending).postDataJSON();
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
  return requestId as string;
}

async function lose(page: Page, button: string) {
  await control(page, "drop");
  const request = await submit(page, button);
  await expect(page.locator(".error")).toBeVisible();
  await page.locator(".error").click();
  return request;
}

async function retry(page: Page, button: string) {
  const request = await lose(page, button);
  expect(await submit(page, button)).toBe(request);
  return request;
}

test("admission, responsive navigation, resilient templates, and three-layer library workflow", async ({
  page,
}) => {
  for (const width of [360, 390, 430, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const nav = await page.getByRole("navigation").boundingBox();
    expect((nav?.y ?? 0) > 600).toBe(width < 700);
    if (process.env.PORTAL_TEST_OUTPUT) {
      await page.screenshot({
        path: `${process.env.PORTAL_TEST_OUTPUT}/discussions-${width}.png`,
        animations: "disabled",
      });
    }
  }
  await page.setViewportSize({ width: 1280, height: 844 });
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/discussions-1280.png`,
      animations: "disabled",
    });
  }
  await page.getByText("Planning our winter exhibition").click();
  await expect(page.locator('a[href^="/attachments/"]')).toHaveCount(3);
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/thread-detail-1280.png`,
      animations: "disabled",
    });
  }
  expect(
    await page
      .locator('a[href^="/attachments/"]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href"))),
  ).toEqual([
    "/attachments/discussions/12/D/0?download",
    "/attachments/discussions/12/D/0?download",
    "/attachments/discussions/12/D/1?download",
  ]);

  await page.getByRole("link", { name: "Convert to issue" }).click();
  // Admin sees non-intrusive diagnostic for broken.yml while valid templates remain usable!
  await expect(page.getByText("Skipped issue templates")).toBeVisible();
  await expect(page.getByText(/broken\.yml/)).toBeVisible();
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/new-issue-1280.png`,
      fullPage: true,
      animations: "disabled",
    });
  }

  const template = page.getByLabel("Template");
  const type = page.locator('select[name="type"]');
  await expect(type).toHaveValue("Task");
  await expect(template.locator("option:checked")).toHaveText("Task");
  await template.selectOption({ label: "Bug" });
  await expect(type).toHaveValue("Bug");
  await template.selectOption({ label: "Feature" });
  await expect(type).toHaveValue("Feature");
  await template.selectOption({ label: "Bug" });
  await expect(type).toHaveValue("Bug");
  await expect(page.getByLabel("Title")).toHaveValue("Planning our winter exhibition");
  await expect(page.getByLabel("Body")).toHaveValue(/discussions\/12/);
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "scene.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(8388609) });
  await expect(page.getByLabel("Body")).toHaveValue(/scene\.mp4.*8388609 B/);
  await page.getByRole("checkbox", { name: "Design" }).check();
  await page.getByRole("checkbox", { name: "Alex" }).check();

  await retry(page, "Publish");
  await expect(page).toHaveURL(/#issues\/13$/);
  await expect(page.locator(".thread-bar")).toContainText("Bug");
  await expect(page.locator(".thread-bar")).toContainText("Open");
  await expect(page.locator(".thread-bar")).toContainText("Design");
  await expect(page.locator(".thread-bar")).toContainText("Alex");
  await expect(page.locator(".prose")).toContainText("discussions/12");
  await expect(page.locator(".prose")).toContainText("scene.mp4");
  await expect(page.locator("video")).toHaveCount(1);
  const redundantMediaProbes: string[] = [];
  const trackMediaProbes = (request: {
    url: () => string;
    headers: () => Record<string, string>;
  }) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/assets/") && request.headers().range === "bytes=0-0") {
      redundantMediaProbes.push(pathname);
    }
  };
  page.on("request", trackMediaProbes);
  await page.getByRole("button", { name: "Assignee", exact: true }).click();
  await expect(page.locator(".inline-panel")).toBeVisible();
  await expect(page.locator("video")).toHaveCount(1);
  expect(redundantMediaProbes).toEqual([]);
  page.off("request", trackMediaProbes);
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/issue-assignee-open-1280.png`,
      animations: "disabled",
    });
  }
  await page.locator(".inline-panel").getByRole("checkbox", { name: "Alex" }).uncheck();
  await page.locator(".inline-panel").getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".thread-bar")).not.toContainText("Alex");
  await page.getByRole("button", { name: "Assignee", exact: true }).click();
  await page.locator(".inline-panel").getByRole("checkbox", { name: "Alex" }).check();
  await page.locator(".inline-panel").getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".thread-bar")).toContainText("Alex");
  await page.getByLabel("Catalog to folder").selectOption({ label: "Library" });
  await expect(page.getByText("Cataloged")).toBeVisible();
  await page.getByLabel("Body").fill("Ready");
  await retry(page, "Comment");
  await expect(page.getByText("Ready", { exact: true })).toHaveCount(1);

  // Three-layer Library: inline cataloged entry keeps clean Asset filename (not size suffix),
  // navigating inside Library does not refetch /files or /members,
  // and trashing/purging Library Entries never harms the underlying inline Asset!
  await page.getByRole("navigation").getByText("Library").click();
  await expect(page.locator(".library-main")).toContainText("scene.mp4");
  await expect(page.locator(".library-main")).not.toContainText("8388609 B");
  await page.getByText("New folder").click();
  await page.getByLabel("Name").fill("Studio");
  await retry(page, "Create");
  await expect(page).toHaveURL(/#files\/[\da-f-]+$/);
  await expect(page.locator(".folder-header h2")).toHaveText("Studio");

  const redundantFetches: string[] = [];
  const trackFetches = (request: { url: () => string; method: () => string }) => {
    const { pathname } = new URL(request.url());
    if (request.method() === "GET" && (pathname === "/files" || pathname === "/members")) {
      redundantFetches.push(pathname);
    }
  };
  page.on("request", trackFetches);
  await page.getByRole("button", { name: /^Assets/ }).click();
  await expect(page.locator("video")).toHaveCount(1);
  expect(redundantFetches).toEqual([]);
  page.off("request", trackFetches);
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/library-assets-1280.png`,
      animations: "disabled",
    });
  }

  await page.getByLabel("Catalog to folder").selectOption({ label: "Studio" });
  await expect(page.getByText("Cataloged")).toBeVisible();

  page.on("request", trackFetches);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.locator(".folder-tree").getByRole("link", { name: "Studio" }).click();
  await expect(page.locator(".folder-header h2")).toHaveText("Studio");
  await expect(page.locator("video")).toHaveCount(1);
  expect(redundantFetches).toEqual([]);
  page.off("request", trackFetches);
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/library-folder-1280.png`,
      animations: "disabled",
    });
  }
  await page.locator(".folder-header").getByRole("button", { name: "Rename" }).click();
  await expect(page.locator(".library-main .inline-panel")).toBeVisible();
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/library-folder-rename-1280.png`,
      animations: "disabled",
    });
  }
  await page.locator(".library-main .inline-panel").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".library-main .inline-panel")).toHaveCount(0);

  await page.getByRole("button", { name: "Move to trash" }).click();
  await page.getByRole("button", { name: /^Trash/ }).click();
  await expect(page.getByRole("button", { name: "Empty from trash" })).toBeVisible();
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/library-trash-1280.png`,
      animations: "disabled",
    });
  }
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Empty from trash" }).click();
  await expect(page.getByText("Trash is empty")).toBeVisible();
  await page.getByRole("button", { name: /^Assets/ }).click();
  await expect(page.locator("video")).toHaveCount(1);

  await page.evaluate(() => {
    location.hash = "issues/13";
  });
  await expect(page.locator("video")).toHaveCount(1);

  await page.evaluate(() => {
    location.hash = "files/00000000-0000-0000-0000-000000000000";
  });
  await expect(page.getByText("Folder not found")).toBeVisible();

  await page.getByRole("navigation").getByText("Boards").click();
  await expect(page.getByRole("heading", { name: "Boards" })).toBeVisible();
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/boards-1280.png`,
      animations: "disabled",
    });
  }

  await page.getByRole("navigation").getByText("Members").click();
  await expect(page.getByText("Alex Example", { exact: false })).toBeVisible();
  await expect(page.getByText("Manage", { exact: true })).toHaveCount(0);
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/members-1280.png`,
      animations: "disabled",
    });
  }

  await page.getByRole("button", { name: /Alex/ }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/settings-1280.png`,
      animations: "disabled",
    });
  }

  // Interrupted physical purge leaves an Asset in `purging` state: AssetsView must render
  // its name, size, and Purging badge without requesting /assets/:id or offering catalog/destroy.
  await page.getByRole("navigation").getByText("Library").click();
  await page.getByRole("button", { name: /^Assets/ }).click();
  await expect(page.locator("video")).toHaveCount(1);
  const failedAssets: number[] = [];
  page.on("response", (res) => {
    if (new URL(res.url()).pathname.startsWith("/assets/") && res.status() >= 400) {
      failedAssets.push(res.status());
    }
  });
  await control(page, "fail-batch");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Destroy asset" }).click();
  await expect(page.getByText("Purging")).toBeVisible();
  await expect(page.getByText("scene.mp4")).toBeVisible();
  await expect(page.getByText("8.0 MB")).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  await expect(page.getByLabel("Catalog to folder")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Destroy asset" })).toHaveCount(0);
  expect(failedAssets).toEqual([]);
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/library-assets-purging-1280.png`,
      animations: "disabled",
    });
  }
});

async function draft(page: Page) {
  await page.getByRole("link", { name: "New discussion" }).click();
  await page.getByLabel("Title").fill("Opening times");
  await page.getByLabel("Body").fill("When do we open?");
}

test("existing comments open as references without converting the discussion", async ({ page }) => {
  await draft(page);
  await submit(page, "Publish");
  await page.getByLabel("Body").fill("Blue hour\n\n[Source](https://example.org/look)");
  await submit(page, "Comment");
  await expect(page.getByText("Blue hour")).toBeVisible();
  await page.getByLabel("Body").fill("What about the rain?");
  await submit(page, "Comment");
  await expect(page.getByText("What about the rain?")).toBeVisible();
  const reloads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/discussions/13") reloads.push(request.method());
  });
  await page.getByRole("link", { name: "Gallery" }).click();
  await expect(page).toHaveURL(/#discussions\/13\/references$/);
  await expect(page.getByText("When do we open?")).toBeVisible();
  await expect(page.getByText("What about the rain?")).toBeVisible();
  await page.getByRole("link", { name: "Table", exact: true }).click();
  await expect(page.getByRole("link", { name: "Table", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByText("When do we open?")).toBeVisible();
  expect(reloads).toEqual([]);
  await page.getByLabel("Search comments").fill("example.org");
  await expect(page.getByText("What about the rain?")).toHaveCount(0);
  await page.getByText("Blue hour").click();
  await page.getByRole("button", { name: "Reply" }).click();
  await page.getByLabel("Body").fill("Keep this light");
  await retry(page, "Reply");
  await expect(page.getByText("Keep this light")).toBeVisible();
  await page.getByRole("link", { name: "Back to overview" }).click();
  await expect(page.getByText("Replies 1")).toBeVisible();
  await page.getByRole("link", { name: "Discussion", exact: true }).click();
  await expect(page.getByText("Keep this light")).toBeVisible();
});

test("a mobile shoot submission keeps both sources and retries only the failed work", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/#discussions/12/references");
  const add = page.getByRole("button", { name: "Add reference" });
  await expect(add).toBeVisible();
  await add.click();
  const buffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await page
    .getByLabel("Choose images")
    .setInputFiles(
      ["coat.png", "shoes.png"].map((name) => ({ name, mimeType: "image/png", buffer })),
    );
  await page.getByLabel("What should we borrow?").fill("Coat and shoes");
  await page.getByLabel("Shared source").fill("https://example.org/look");
  await page.getByLabel("Image source 2").fill("https://example.org/shoes");
  const uploads: string[] = [];
  await page.route("**/uploads", async (route) => {
    uploads.push(route.request().postDataJSON().name);
    if (uploads.length === 2) return route.fulfill({ status: 429 });
    await route.continue();
  });
  const comments: { body: string; requestId: string }[] = [];
  await page.route("**/discussions/12", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    comments.push(route.request().postDataJSON());
    if (comments.length === 1) return route.fulfill({ response: await route.fetch(), body: "" });
    await route.continue();
  });
  const post = page.getByRole("button", { name: "Post reference" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await post.click();
  await page.locator(".error").click();
  await post.click();
  await page.locator(".error").click();
  await post.click();
  await expect(page.getByText("Coat and shoes", { exact: true })).toHaveCount(1);
  expect(uploads).toEqual(["coat.png", "shoes.png", "shoes.png"]);
  expect(comments).toHaveLength(2);
  expect(comments[0].requestId).toBeTruthy();
  expect(comments[1]).toEqual(comments[0]);
  expect(comments[0].body).not.toContain("<!--");
  await expect(page.getByRole("img", { name: /Reference view/ })).toHaveCount(2);
  await expect(page.locator('a[href="https://example.org/look"]')).toHaveCount(1);
  await expect(page.locator('a[href="https://example.org/shoes"]')).toHaveCount(1);
  await page.getByRole("link", { name: "Discussion", exact: true }).click();
  await expect(page.getByText("Coat and shoes")).toBeVisible();
  await expect(page.locator('a[href*="/assets/"][download]')).toHaveCount(2);
});

test("GitHub photos use the authenticated attachment order in both views", githubPhotos);
test("Markdown references resolve source links and both kinds of photo", markdownReferences);

test("a large overview limits previews but searches the entire discussion", async ({ page }) => {
  await page.route("**/discussions/12", async (route) => {
    const response = await route.fetch();
    const thread = await response.json();
    thread.comments = Array.from({ length: 200 }, (_, i) => ({
      id: `c${i}`,
      author: { name: `Photo ${i}` },
      updatedAt: thread.updatedAt,
      body: `Scene ${i}\n\nhttps://example.org/source/${i}\n\n![remote](https://external.example/${i}.jpg)`,
    }));
    await route.fulfill({ response, json: thread });
  });
  await page.goto("/#discussions/12/references");
  const entries = page.getByRole("link", { name: /Scene \d+/ });
  await expect(entries).toHaveCount(18);
  await expect(page.locator('img[src^="https://external.example/"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(entries).toHaveCount(36);
  await page.getByLabel("Search comments").fill("Photo 0");
  await expect(entries).toHaveCount(1);
  await expect(page.locator('a[href="https://example.org/source/0"]')).toBeVisible();
});

test("replays a discussion, comments and replies but allows a deliberate identical comment", async ({
  page,
}) => {
  await draft(page);
  await control(page, "repair");
  await retry(page, "Publish");
  await expect(page).toHaveURL(/#discussions\/13$/);
  await page.getByLabel("Body").fill("At noon");
  const first = await retry(page, "Comment");
  await expect(page.getByText("At noon", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Reply" }).click();
  await page.locator("article").getByLabel("Body").fill("Agreed");
  await retry(page, "Reply");
  await expect(page.locator(".reply-branch")).toHaveCount(1);
  await page.getByLabel("Body").fill("At noon");
  expect(await submit(page, "Comment")).not.toBe(first);
  await expect(page.getByText("At noon", { exact: true })).toHaveCount(2);
});

test("editing even back to the original text starts a new request", async ({ page }) => {
  await page.getByText("Planning our winter exhibition").click();
  const editor = page.getByLabel("Body");
  await editor.fill("First");
  const first = await lose(page, "Comment");
  await editor.fill("Revised");
  await editor.fill("First");
  expect(await submit(page, "Comment")).not.toBe(first);
  await expect(page.getByText("First", { exact: true })).toHaveCount(2);
});

for (const kind of ["issue", "discussion", "comment"]) {
  test(
    "warns after confirmed " + kind + " when neither recovery path is available",
    async ({ page }) => {
      if (kind === "issue") {
        await page.getByRole("navigation").getByText("Issues").click();
        await page.getByRole("link", { name: "New issue" }).click();
        await page.getByLabel("Title").fill("Opening times");
        await page.getByLabel("Body").fill("Set the schedule");
      } else if (kind === "discussion") {
        await draft(page);
      } else {
        await page.getByText("Planning our winter exhibition").click();
        await page.getByLabel("Body").fill("Opening times");
      }
      await control(page, "warning");
      await submit(page, kind === "comment" ? "Comment" : "Publish");
      await expect(page.getByText("Opening times", { exact: true })).toBeVisible();
      await expect(page.locator(".error")).toContainText(
        "Contribution saved. Ask an admin to verify authorship and assignments.",
      );
    },
  );
}

test("retains the request after a failed attachment upload", async ({ page }) => {
  await draft(page);
  const first = await lose(page, "Publish");
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) });
  await expect(page.locator(".error")).toBeVisible();
  await page.locator(".error").click();
  expect(await submit(page, "Publish")).toBe(first);
  await expect(page).toHaveURL(/#discussions\/13$/);
});

test("members admin panels handle group chips, active invites, mobile layout, and creator entry moves out of restricted folders", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.getByRole("navigation").getByText("Members").click();
  for (const name of ["Curators", "Operations", "Exhibitions"]) {
    await page.getByText("Manage groups").click();
    const groupsPanel = page.locator("details", { hasText: "Manage groups" });
    await groupsPanel.locator('input[name="name"]').last().fill(name);
    await groupsPanel.getByRole("button", { name: "Create" }).click();
    await expect(page.locator(".segmented")).toContainText(name);
  }

  await page.getByText("Invite members").click();
  const invitePanel = page.locator("details", { hasText: "Invite members" });
  await invitePanel.getByRole("checkbox", { name: "Operations" }).check();
  await invitePanel.getByRole("checkbox", { name: "Exhibitions" }).check();
  await invitePanel.getByRole("button", { name: "Create invite" }).click();
  const inviteUrl = await invitePanel.locator("input[readonly]").inputValue();
  await invitePanel.getByRole("button", { name: "Done" }).click();

  await page.getByText("Invite members").click();
  await page.getByText("Manage groups").click();
  await expect(page.locator(".panel-list")).toContainText("Uses: 1");
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/members-expanded-1280.png`,
      fullPage: true,
      animations: "disabled",
    });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  if (process.env.PORTAL_TEST_OUTPUT) {
    await page.screenshot({
      path: `${process.env.PORTAL_TEST_OUTPUT}/members-expanded-390.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1280, height: 844 });

  // Create a shared folder, admit a regular member who uploads into it, then restrict the folder
  // to Curators: the creator must still be able to move their entry back to Library root.
  await page.getByRole("navigation").getByText("Library").click();
  await page.getByText("New folder").click();
  await page.getByLabel("Name").fill("Vault");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".folder-header h2")).toHaveText("Vault");

  await signOut(page);
  await page.goto(inviteUrl);
  const { code } = await sendCode(page, "creator@example.test");
  await page.getByLabel("Verification code").fill(code);
  await page.getByLabel("Nickname").fill("Sam");
  await page.getByLabel("Real name").fill("Sam Creator");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByText("Planning our winter exhibition").waitFor();

  await page.getByRole("navigation").getByText("Library").click();
  await page.locator(".folder-tree").getByRole("link", { name: "Vault" }).click();
  await expect(page.locator(".folder-header h2")).toHaveText("Vault");
  await page
    .locator(".heading input[type=file]")
    .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("draft") });
  await expect(page.locator(".library-main")).toContainText("notes.txt");

  // Sign back in as owner and restrict Vault to Curators (Sam is not a Curators lead).
  await page.getByRole("button", { name: /Sam/ }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email", { exact: true }).waitFor();
  await control(page, "expire-cooldown");
  const { code: ownerCode } = await sendCode(page, owner);
  await page.getByLabel("Verification code").fill(ownerCode);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: /Alex/ }).waitFor();

  await page.getByRole("navigation").getByText("Library").click();
  await page.locator(".folder-tree").getByRole("link", { name: "Vault" }).click();
  await page.locator(".folder-header").getByRole("button", { name: "Rename" }).click();
  await page
    .locator('.library-main .inline-panel select[name="group"]')
    .selectOption({ label: "Curators" });
  await page.locator(".library-main .inline-panel").getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".library-main .inline-panel")).toHaveCount(0);

  // Sign back in as Sam: Vault is no longer writable, yet Move to folder must still offer Library.
  await signOut(page);
  await control(page, "expire-cooldown");
  const { code: samCode } = await sendCode(page, "creator@example.test");
  await page.getByLabel("Verification code").fill(samCode);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: /Sam/ }).waitFor();

  await page.getByRole("navigation").getByText("Library").click();
  await page.locator(".folder-tree").getByRole("link", { name: "Vault" }).click();
  await expect(page.locator(".library-main")).toContainText("notes.txt");
  const moveSelect = page.getByLabel("Move to folder");
  await expect(moveSelect).toBeVisible();
  await expect(moveSelect.locator("option:checked")).toHaveText("Vault");
  await moveSelect.selectOption({ label: "Library" });
  await expect(page.locator(".library-main")).toContainText("No entries in this folder");
  await page.locator(".folder-tree").getByRole("link", { name: "Library" }).click();
  await expect(page.locator(".library-main")).toContainText("notes.txt");
});
