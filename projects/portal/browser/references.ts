import { expect, type Page } from "@playwright/test";

async function openGallery(page: Page, body: string) {
  await page.route("**/discussions/12", async (route) => {
    const response = await route.fetch();
    const thread = await response.json();
    thread.comments = [{ id: "C_7", body, updatedAt: thread.updatedAt, author: { name: "Sam" } }];
    await route.fulfill({ response, json: thread });
  });
  await page.goto("/#discussions/12/references");
  await expect(page.getByRole("link", { name: /Sam/ })).toBeVisible();
}

const pixel = {
  contentType: "image/png",
  body: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
};

export async function githubPhotos({ page }: { page: Page }) {
  const uploads = "https://github.com/user-attachments/assets";
  const external: string[] = [];
  await page.route("https://github.com/**", (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  const proxy = "/attachments/discussions/12/C_7";
  await page.route(`**${proxy}/1`, (route) => route.fulfill(pixel));
  await openGallery(
    page,
    [
      `[brief.pdf](${uploads}/doc) [same file](${uploads}/doc)`,
      `![Look](${uploads}/photo) ![Again](${uploads}/photo)`,
    ].join("\n\n"),
  );
  for (const view of ["Gallery", "Table"]) {
    await page.getByRole("link", { name: view, exact: true }).click();
    const photo = page.getByRole("img", { name: /Reference view/ });
    await expect(photo).toHaveAttribute("src", `${proxy}/1`);
    await expect(photo).toHaveJSProperty("naturalWidth", 1);
  }
  expect(external).toEqual([]);
}

export async function markdownReferences({ page }: { page: Page }) {
  const origin = new URL(page.url()).origin;
  const proxy = "/attachments/discussions/12/C_7/0";
  await page.route("**/assets/coat", (route) => route.fulfill(pixel));
  await page.route(`**${proxy}`, (route) => route.fulfill(pixel));
  await openGallery(
    page,
    [
      "[Source][LOOK] ![coat][] [![Frame][shot]][site]",
      "",
      "[unused]: https://github.com/user-attachments/assets/unused",
      "[look]: https://example.org/look",
      "[look]: https://example.org/duplicate",
      `[coat]: ${origin}/assets/coat`,
      "[shot]: https://github.com/user-attachments/assets/photo",
      "[site]: https://example.org/site",
    ].join("\n"),
  );
  await expect(page.locator('a[href="https://example.org/look"]')).toBeVisible();
  await expect(page.locator('img[src$="/assets/coat"]')).toHaveJSProperty("naturalWidth", 1);
  await expect(page.locator(`img[src="${proxy}"]`)).toHaveJSProperty("naturalWidth", 1);
  await page.getByRole("link", { name: "Table", exact: true }).click();
  await expect(page.locator('a[href="https://example.org/look"]')).toBeVisible();
  await expect(page.locator('a[href="https://example.org/site"]')).toBeVisible();
  await expect(page.locator('a[href="https://example.org/duplicate"]')).toHaveCount(0);
  await expect(page.getByRole("img", { name: /Reference view/ })).toHaveCount(2);
}
