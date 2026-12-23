import { expect, test } from "@playwright/test";

test("admission, responsive navigation and discussion handoff", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill("owner@example.test");
  await page.getByRole("button", { name: "Send code" }).click();
  await page.getByLabel("Verification code").waitFor();
  const subject = await (await page.request.get("/mailbox")).text();
  await page.getByLabel("Verification code").fill(subject.slice(0, 6));
  await page.getByLabel("Nickname").fill("Alex");
  await page.getByLabel("Real name").fill("Alex Example");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByText("Planning our winter exhibition").waitFor();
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
  // Lose the first HTTP response only after the Worker has confirmed the creation.
  await page.route(
    "**/issues",
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({ number: 13 });
      await route.abort();
    },
    { times: 1 },
  );
  const publish = page.getByRole("button", { name: "Publish" });
  await publish.click();
  await expect(page.locator(".error")).toBeVisible();
  await page.locator(".error").click();
  await publish.click();
  await expect(page).toHaveURL(/#issues\/13$/);
  await page.getByRole("navigation").getByText("Files").click();
  await expect(page.locator("video")).toHaveCount(1);
  await page.getByRole("navigation").getByText("Members").click();
  await expect(page.getByText("Alex Example", { exact: false })).toBeVisible();
});
