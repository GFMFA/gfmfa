import type { Bindings } from "../src/core.ts";
import worker from "../src/worker.ts";

let subject = "";
const category = { name: "General", id: "general", slug: "general" };
const root = {
  number: 12,
  id: "D",
  title: "Planning our winter exhibition",
  url: "https://github.com/demo/work/discussions/12",
  body: "Which room should we use? [Brief.pdf](https://example.test)",
  author: { login: "studio" },
  updatedAt: "2026-10-04T12:00:00Z",
  category,
  labels: { nodes: [{ name: "Design" }] },
  comments: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false } },
};
const data = {
  repository: {
    discussionCategories: { nodes: [category] },
    issueTypes: { nodes: [{ name: "Task", id: "task" }] },
    labels: { nodes: [{ name: "Design" }] },
    discussion: root,
    discussions: { nodes: [root], pageInfo: {} },
    issues: { nodes: [], pageInfo: {} },
  },
  organization: { projectsV2: { nodes: [], pageInfo: {} } },
};
let probed = false;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/access_tokens")) return Response.json({ token: "fixture" });
  if (url.endsWith("/graphql")) return Response.json({ data });
  if (url.endsWith("ISSUE_TEMPLATE")) return new Response(null, { status: 404 });
  if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "test" });
  if (url.includes("uploadType=resumable"))
    return new Response(null, {
      headers: { Location: "https://www.googleapis.com/upload/drive/v3/files?upload_id=1" },
    });
  if (url.includes("upload_id=1")) {
    const range = new Headers(init?.headers).get("content-range");
    if (range === "bytes 0-8388607/8388609") return new Response(null, { status: 500 });
    if (range === "bytes */8388609") {
      probed = true;
      return new Response(null, { status: 308, headers: { Range: "bytes=0-8388607" } });
    }
    if (range === "bytes 8388608-8388608/8388609" && probed) return Response.json({ id: "file" });
  }
  if (url.includes("alt=media")) return new Response(null);
  throw Error("Unexpected upstream");
};
export default {
  fetch(request: Request, env: Bindings) {
    if (new URL(request.url).pathname === "/mailbox") return new Response(subject);
    return worker.fetch(request, {
      ...env,
      ORIGIN: "http://127.0.0.1:8793",
      CLIENT: "test",
      DRIVE_ROOT: "root",
      MAX_BYTES: "1000000000",
      INSTALLATION: "1",
      KEY: "fixture",
      OWNER: "owner@example.test",
      REPO: "demo/work",
      EMAIL: {
        async send(m) {
          subject = m.subject;
        },
      },
    });
  },
};
