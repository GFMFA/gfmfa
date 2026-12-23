import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "browser",
  outputDir: process.env.PORTAL_TEST_OUTPUT ?? "dist/results",
  use: { baseURL: "http://127.0.0.1:8793" },
  webServer: {
    command: "node browser/server.ts",
    url: "http://127.0.0.1:8793/locale",
    timeout: 30000,
  },
  timeout: 30000,
});
