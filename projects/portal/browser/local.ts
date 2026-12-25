import type { Bindings } from "../src/core.ts";
import worker from "../src/worker.ts";
import { boundary } from "../test/boundary.ts";

function setup(db: D1Database) {
  const f = boundary(db);
  globalThis.fetch = f.fetch;
  f.github.handler.templateFiles = {
    "Bug.yml":
      "name: Bug\ntype: Bug\nbody:\n  - type: textarea\n    attributes: {label: Body}\n    validations: {required: true}",
    "Feature.yml":
      "name: Feature\ntype: Feature\nbody:\n  - type: textarea\n    attributes: {label: Body}\n    validations: {required: true}",
    "Task.yml":
      "name: Task\ntype: Task\nbody:\n  - type: textarea\n    attributes: {label: Body}\n    validations: {required: true}",
    "broken.yml": "name: Broken\nbody: [",
  };
  f.drive.controls.interruptChunk = true;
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
    labels: {
      nodes: [{ name: "Design", id: "L" }],
      totalCount: 1,
      pageInfo: { hasNextPage: false },
    },
    comments: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false } },
  };

  f.github.discussions.push(root);
  return f;
}

let providers: ReturnType<typeof setup> | undefined;

export default {
  async fetch(request: Request, env: Bindings) {
    providers ??= setup(env.DB);
    const f = providers;
    const path = new URL(request.url).pathname;
    if (path === "/mailbox") return Response.json(f.mail.at(-1) ?? null);
    if (request.method === "POST" && path === "/__test/expire-cooldown") {
      await env.DB.prepare("DELETE FROM limits").run();
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && (path === "/__test/warning" || path === "/__test/repair")) {
      f.faults.afterCommit = 1;
      f.faults.queue = path === "/__test/warning";
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && path === "/__test/fail-batch") {
      f.faults.failBatch = true;
      return new Response(null, { status: 204 });
    }
    const bindings: Bindings = {
      ...env,
      ORIGIN: "http://127.0.0.1:8793",
      CLIENT: "test",
      DRIVE_ROOT: "root",
      MAX_BYTES: "1000000000",
      INSTALLATION: "1",
      KEY: "fixture",
      OWNER: "owner@example.test",
      REPO: "demo/work",
      DB: f.DB,
      EMAIL: f.EMAIL,
      EVENTS: f.EVENTS,
    };
    const response = await worker.fetch(request, bindings);
    if (request.method === "POST") f.faults.queue = false;
    if (f.jobs.length) {
      const messages = f.jobs.splice(0).map((body) => ({ body }));
      await worker.queue({ messages }, bindings);
    }
    return response;
  },
};
