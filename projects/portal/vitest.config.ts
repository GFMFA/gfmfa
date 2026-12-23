import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { runtime } from "./runtime.ts";
export default defineConfig({
  plugins: [
    cloudflareTest({
      miniflare: {
        ...runtime,
        d1Databases: ["DB"],
        bindings: { MIGRATIONS: await readD1Migrations("migrations") },
      },
    }),
  ],
  test: { include: ["test/*.worker.test.ts"] },
});
