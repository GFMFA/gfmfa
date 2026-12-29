import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  environments: {
    client: {
      build: {
        rolldownOptions: {
          input: { app: "index.html", pdf: "pdf.html" },
          output: {
            codeSplitting: {
              includeDependenciesRecursively: false,
              groups: [
                {
                  name: "runtime",
                  test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]|preload-helper|[\\/](api|session|recognition|router|upload)\.ts$|[\\/](ui|media|Controls|Profiles|Page|PostList)\.tsx$/,
                  priority: 10,
                },
                {
                  name: "shared",
                  test: /[\\/]src[\\/](client[\\/].*\.tsx?$|projections\.ts$)/,
                  minShareCount: 2,
                },
              ],
            },
          },
        },
      },
    },
  },
  resolve: { dedupe: ["prosemirror-model", "prosemirror-state", "prosemirror-view"] },
});
