import { test } from "node:test";
import { google } from "../provider.ts";
import { open } from "./browser.ts";

for (let i = 0; i < 18; i++) test(`probe ${i}`, async (t) => {
  const { page, env } = await open(t);
  google(t, { interrupt: 0, beforeInterrupt: () => page.close() });
  const drive = `${env.ORIGIN}/?tab=drive`;
  await page.goto(drive);
  page.on("response", (r) => {
    if (r.url().endsWith("/api/begin")) console.log("begin probe", i, r.status());
  });
  const closed = page.waitForEvent("close");
  const file = { name: "先发.txt", mimeType: "text/plain", buffer: Buffer.from("first") };
  const other = { ...file, name: "排队.txt", buffer: Buffer.from("second") };
  await page.getByLabel("上传文件", { exact: true }).setInputFiles([file, other]);
  await closed;
  const resumed = await page.context().newPage();
  resumed.setDefaultTimeout(7000);
  resumed.on("response", async (r) => {
    if (r.url().endsWith("/api/pending")) console.log("pending probe", i, await r.text());
  });
  await resumed.goto(drive);
  await resumed.getByLabel("重新选择先发.txt").waitFor();
  try {
    await resumed.getByLabel("重新选择排队.txt").setInputFiles(other);
  } catch (err) {
    console.log("failed probe", i, await resumed.locator("body").innerText());
    throw err;
  }
  await resumed.getByRole("button", { name: "继续上传" }).click();
  await resumed.getByRole("button", { name: "预览排队.txt" }).waitFor();
  await resumed.getByLabel("重新选择先发.txt").waitFor();
});
