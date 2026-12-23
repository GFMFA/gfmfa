import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { network } from "./network.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});
it("verifies exact webhook bytes and deduplicates successful deliveries", async () => {
  const { bindings, jobs } = await network();
  const raw = JSON.stringify({
    repository: { full_name: "demo/work" },
    issue: { number: 1, node_id: "I_1" },
    action: "closed",
  });
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    bytes.encode("hook"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.encode(raw)));
  const post = (body: string) =>
    worker.fetch(
      new Request(`${bindings.ORIGIN}/webhook`, {
        method: "POST",
        body,
        headers: {
          "X-Hub-Signature-256": `sha256=${Array.from(sig, (x) => x.toString(16).padStart(2, "0")).join("")}`,
          "X-GitHub-Delivery": "abc",
          "X-GitHub-Event": "issues",
        },
      }),
      bindings,
    );
  expect((await post(`${raw} `)).status).toBe(403);
  expect((await post(raw)).ok).toBe(true);
  expect((await post(raw)).ok).toBe(true);
  expect(jobs).toHaveLength(1);
});
it("coalesces assignments until the recipient reads the root", async () => {
  const { owner, member, bindings, jobs, mail, request } = await network();
  const me = await (await request("/me", undefined, member)).json<{ id: string }>();
  const create = () =>
    request("/issues", { title: "Walk", body: "Intro", assigned: [me.id] }, owner);
  await create();
  expect(jobs).toHaveLength(1);
  const consume = () => worker.queue({ messages: [{ body: jobs[0] }] }, bindings);
  await consume();
  await consume();
  expect(mail.filter((m) => m.subject.startsWith("Re:"))).toHaveLength(1);
  await request("/issues/1", undefined, member);
  await consume();
  expect(mail.filter((m) => m.subject.startsWith("Re:"))).toHaveLength(2);
});

import { root } from "./network.ts";

it("does not send a proxied author mail for their own webhook reply", async () => {
  const { request, member, mail, handler, bindings } = await network();
  await request("/issues", { title: "Walk", body: "Intro" }, member);
  handler.write = () => ({ addComment: { commentEdge: { node: { id: "C" } } } });
  expect((await request("/issues/1", { action: "comment", body: "Update" }, member)).ok).toBe(true);
  handler.read = () => ({
    repository: {
      issue: {
        ...root,
        comments: { pageInfo: {}, nodes: [{ id: "C", body: "Update", author: { login: "bot" } }] },
      },
    },
  });
  await worker.queue(
    {
      messages: [
        { body: { kind: "issues", number: 1, node: "C", sender: "APP", reason: "created" } },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:"))).toHaveLength(0);
});
