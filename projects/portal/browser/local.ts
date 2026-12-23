import type { Bindings } from "../src/core.ts";
import worker from "../src/worker.ts";

let subject = "";
const category = { name: "General", id: "general", slug: "general" };
const root = {
  number: 12,
  id: "D",
  title: "Planning our winter exhibition",
  url: "https://github.com/demo/work/discussions/12",
  body: "Which room should we use? [A](https://github.com/user-attachments/assets/a) [Again](https://github.com/user-attachments/assets/a) [B](https://github.com/user-attachments/assets/b)",
  bodyHTML:
    '<a href="https://private-user-images.githubusercontent.com/1/a">A</a><a href="https://private-user-images.githubusercontent.com/1/b">B</a>',
  author: { login: "studio" },
  updatedAt: "2026-10-04T12:00:00Z",
  category,
  labels: { nodes: [{ name: "Design" }] },
  comments: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false } },
};
const data = {
  repository: {
    id: "R",
    issue: {
      ...root,
      id: "I",
      number: 13,
      issueType: { name: "Bug" },
      state: "OPEN",
      assignees: { nodes: [] },
    },
    discussionCategories: { nodes: [category] },
    issueTypes: {
      nodes: [
        { name: "Task", id: "task" },
        { name: "Bug", id: "bug" },
        { name: "Feature", id: "feature" },
      ],
    },
    labels: { nodes: [{ name: "Design" }] },
    discussion: root,
    discussions: { nodes: [root], pageInfo: {} },
    issues: { nodes: [], pageInfo: {} },
  },
  organization: { projectsV2: { nodes: [], pageInfo: {} } },
};
let issueNumber = 12;
let probed = false;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/access_tokens")) return Response.json({ token: "fixture" });
  if (url.endsWith("/graphql")) {
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.startsWith("mutation")) {
      const i = variables.input;
      if (
        i.issueTypeId !== "bug" ||
        !i.body.includes("discussions/12") ||
        !i.body.includes("scene.mp4")
      )
        return Response.json({ errors: [{ message: "Unexpected issue" }] });
      issueNumber++;
      return Response.json({
        data: { createIssue: { issue: { id: `I${issueNumber}`, number: issueNumber } } },
      });
    }
    return Response.json({ data });
  }
  if (url.startsWith("https://private-user-images.githubusercontent.com/"))
    return new Response("ok");
  if (url.endsWith("ISSUE_TEMPLATE"))
    return Response.json(
      ["Bug", "Feature", "Task"].map((name) => ({ type: "file", name: `${name}.yml` })),
    );
  if (url.endsWith(".yml")) {
    const type = url.split("/").at(-1)?.slice(0, -4);
    return new Response(
      `name: ${type}\ntype: ${type}\nbody:\n  - type: textarea\n    attributes: {label: Body}\n    validations: {required: true}`,
    );
  }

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
      EVENTS: { async send() {} },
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
