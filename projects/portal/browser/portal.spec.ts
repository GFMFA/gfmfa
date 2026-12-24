import { test as base, expect, type Page } from "@playwright/test";

async function control(
  page: Page,
  action: "reset" | "drop" | "repair" | "warning" | "expire-cooldown",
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

async function start(page: Page) {
  await control(page, "reset");
  await page.goto("/");
  return sendCode(page);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Alex", exact: true }).click();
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
    const { code } = await start(page);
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
  await expect(page.getByRole("button", { name: "Alex", exact: true })).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("a returning Member can sign in with just a six-digit code", async ({ page }) => {
  await signOut(page);
  await control(page, "expire-cooldown");
  const { code } = await sendCode(page);
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Alex", exact: true })).toBeVisible();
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

test("admission, responsive navigation and discussion handoff", async ({ page }) => {
  for (const width of [360, 430, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 810 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const nav = await page.getByRole("navigation").boundingBox();

    expect((nav?.y ?? 0) > 600).toBe(width < 700);
    if (process.env.PORTAL_TEST_OUTPUT)
      await page.screenshot({ path: `${process.env.PORTAL_TEST_OUTPUT}/${width}.png` });
  }
  await page.getByText("Planning our winter exhibition").click();
  await expect(page.locator('a[href^="/attachments/"]')).toHaveCount(3);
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
  await expect(page.getByLabel("Body")).toHaveValue(/scene.mp4.*8388609 B/);

  await retry(page, "Publish");
  await expect(page).toHaveURL(/#issues\/13$/);
  await expect(page.getByText("Bug · Open", { exact: false })).toBeVisible();
  await expect(page.locator(".prose")).toContainText("discussions/12");
  await expect(page.locator(".prose")).toContainText("scene.mp4");
  await page.getByLabel("Body").fill("Ready");
  await retry(page, "Comment");
  await expect(page.getByText("Ready", { exact: true })).toHaveCount(1);
  await page.getByRole("navigation").getByText("Files").click();
  await expect(page.locator("video")).toHaveCount(1);
  await page.getByRole("navigation").getByText("Members").click();
  await expect(page.getByText("Alex Example", { exact: false })).toBeVisible();
});

async function draft(page: Page) {
  await page.getByRole("link", { name: "New discussion" }).click();
  await page.getByLabel("Title").fill("Opening times");
  await page.getByLabel("Body").fill("When do we open?");
}

test("a mobile collection keeps two image sources and replies together after a lost response", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await draft(page);
  await page.getByLabel("Reference collection").check();
  await submit(page, "Publish");
  await page.getByRole("button", { name: "Add reference" }).click();
  const form = page.getByRole("form", { name: "Reference" });
  await form.getByLabel("Title").fill("Winter layers");
  await form.getByLabel("Source URL", { exact: true }).fill("https://example.org/look");
  const buffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await form
    .getByLabel("Images")
    .setInputFiles(
      ["coat.png", "cuff.png"].map((name) => ({ name, mimeType: "image/png", buffer })),
    );
  await form.getByLabel("Image source URL 2").fill("https://example.org/cuff");
  const save = form.getByRole("button", { name: "Save" });
  const uploads: string[] = [];
  await page.route("**/uploads", async (route) => {
    uploads.push(route.request().postDataJSON().name);
    if (uploads.length === 2) return route.fulfill({ status: 429 });
    await route.continue();
  });
  // The Drive fixture returns headers only. Supply image bytes after authorization.
  await page.route("**/assets/*", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    await route.fulfill({ response, body: buffer });
  });
  await page.route(
    "**/discussions/13",
    async (route) => {
      await route.fulfill({ response: await route.fetch(), body: "" });
    },
    { times: 1 },
  );
  await save.click();
  await page.locator(".error").click();
  await save.click();
  await page.locator(".error").click();
  await save.click();
  const board = page.getByRole("region", { name: "Reference collection" });
  const entry = board.getByRole("link", { name: /Winter layers/ });
  await expect(entry).toHaveCount(1);
  expect(uploads).toEqual(["coat.png", "cuff.png", "cuff.png"]);
  await expect(entry).toContainText("Alex");
  await expect(entry.getByRole("img")).toHaveCount(2);
  await expect(entry.getByRole("img").last()).toHaveJSProperty("naturalWidth", 1);
  await expect(board.getByRole("link", { name: "example.org" })).toHaveCount(2);
  await expect(board.locator('a[href="https://example.org/cuff"]')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await entry.click();
  await page.getByRole("button", { name: "Reply" }).click();
  await page.locator("article").getByLabel("Body").fill("Keep the cuffs");
  await retry(page, "Reply");
  await expect(page.locator(".reply")).toContainText("Keep the cuffs");
  await page.getByRole("link", { name: "All references" }).click();
  await page.setViewportSize({ width: 1200, height: 850 });
  await board.getByRole("button", { name: "Table" }).click();
  await expect(entry).toContainText("Replies 1");
});

test("collection edits keep ordinary comments and searchable link submissions separate", async ({
  page,
}) => {
  await draft(page);
  await page.getByLabel("Reference collection").check();
  await submit(page, "Publish");
  await page.getByLabel("Body").fill("Native comment");
  await submit(page, "Comment");
  await expect(page.getByText("Native comment")).toBeVisible();
  await page.getByRole("button", { name: "Add reference" }).click();
  const form = page.getByRole("form", { name: "Reference" });
  await form.getByLabel("Source URL", { exact: true }).fill("https://example.org/palette");
  await form.getByLabel("Tags").fill("pastel");
  await form.getByRole("button", { name: "Save" }).click();
  const board = page.getByRole("region", { name: "Reference collection" });
  await board.getByRole("button", { name: "Table" }).click();
  await expect(board.getByText("Contributor", { exact: true })).toBeVisible();
  const query = board.getByLabel("Search references");
  await query.fill("linen");
  await expect(board.getByText("pastel")).toHaveCount(0);
  await expect(page.getByText("Native comment")).toBeVisible();
  await query.fill("pastel");
  await board.getByText("pastel").click();
  await expect(page.getByRole("link", { name: "All references" })).toBeVisible();
  await page.getByRole("button", { name: "Edit" }).click();
  await form.getByLabel("Title").fill("Muted tones");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Muted tones")).toBeVisible();
  await page.getByRole("link", { name: "All references" }).click();
  await expect(board.getByText("Muted tones")).toHaveCount(1);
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
  await expect(page.locator(".reply")).toHaveCount(1);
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

test("reuses the Folder request after losing the response", async ({ page }) => {
  await page.getByRole("navigation").getByText("Files").click();
  await page.getByText("New folder").click();
  await page.getByLabel("Name").fill("Art");
  await retry(page, "Create");
  await expect(page).toHaveURL(/#files\/[\da-f-]+$/);
  await page.getByRole("navigation").getByText("Files").click();
  await expect(page.getByRole("link", { name: "Art" })).toHaveCount(1);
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
      } else if (kind === "discussion") await draft(page);
      else {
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

test("never falls back to root while a Folder is awaiting repair", async ({ page }) => {
  await page.getByRole("navigation").getByText("Files").click();
  await page.getByText("New folder").click();
  await page.getByLabel("Name").fill("Pending");
  await control(page, "repair");
  await submit(page, "Create");
  await expect(page).toHaveURL(/#files\/[\da-f-]+$/);
  await expect(
    page.getByText("This folder is unavailable. It may still be syncing."),
  ).toBeVisible();
  await expect(page.locator("input[type=file]")).toHaveCount(0);
  await expect(page.getByText("New folder")).toHaveCount(0);
  await page.locator('main a[href="#files"]').click();
  await expect(page.getByText("New folder")).toBeVisible();
});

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
