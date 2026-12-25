import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { network, root } from "./network.ts";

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

it("coalesces assignments until the recipient reads the root and notifies assignees on state and board changes", async () => {
  const { owner, member, connect, bindings, jobs, mail, request } = await network();
  // Even after connecting a GitHub External Identity, notifications stay enabled by default!
  await connect();
  const me = await (await request("/me", undefined, member)).json<{ id: string; email: string }>();
  await request("/issues", { title: "Walk", body: "Intro", assigned: [me.id] }, owner);
  expect(jobs).toHaveLength(1);
  const consume = (job = jobs.at(-1)) => {
    if (!job) throw Error("Missing job");
    return worker.queue({ messages: [{ body: job }] }, bindings);
  };
  await consume();
  await consume();
  expect(mail.filter((m) => m.subject.startsWith("Re:"))).toHaveLength(1);

  // Reading the Root Thread clears unread state so a subsequent state change sends a fresh email.
  await request("/issues/1", undefined, member);
  await request("/issues/1", { action: "state", state: "CLOSED" }, owner);
  await consume();
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(2);

  // Board status change also notifies active assignees after reading.
  await request("/issues/1", undefined, member);
  await request("/status/1", { project: 1, item: "P1", option: "O" }, owner);
  await consume();
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(3);

  // Opting out silences future emails.
  await request("/issues/1", undefined, member);
  await request("/profile", { name: "Example", real: "Member", notify: false }, member);
  await request("/issues/1", { action: "state", state: "OPEN" }, owner);
  await consume();
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(3);
});

it("notifies bound Members on native GitHub @login mentions and never notifies on self-actions", async () => {
  const { request, member, owner, connect, mail, issues, bindings } = await network();
  await connect();
  const me = await (await request("/me", undefined, member)).json<{ email: string }>();

  // Native GitHub issue mentioning @writer notifies the bound Member.
  issues.push({
    ...root,
    id: "I_gh",
    number: 1,
    title: "Native mention",
    body: "Please inspect @writer",
    author: { id: "U_other", login: "outsider" },
    url: "https://github.com/demo/work/issues/1",
    updatedAt: new Date().toISOString(),
  });
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 1,
            node: "I_gh",
            sender: "U_other",
            reason: "opened",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);

  // Self-triggered reply on Portal never emails the author even when webhook echoes back.
  await request("/issues", { title: "Walk", body: "Intro" }, member);
  await request("/issues/2", { action: "comment", body: "Update" }, member);
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 2,
            node: "C_1",
            sender: "BOT_portal",
            senderLogin: "portal[bot]",
            senderType: "Bot",
            reason: "created",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);

  await request("/issues/2", { action: "state", state: "CLOSED" }, member);
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 2,
            node: "I_2",
            sender: "BOT_portal",
            senderLogin: "portal[bot]",
            senderType: "Bot",
            reason: "closed",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);

  await request("/issues/1", undefined, member);
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 1,
            node: "I_gh",
            sender: "U_other",
            reason: "assigned",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);

  // Native GitHub comment authored by @writer mentioning @writer never self-notifies.
  issues[0].comments.nodes.push({
    id: "C_self",
    body: "Self note @writer",
    author: { id: "U_1", login: "writer" },
    updatedAt: new Date().toISOString(),
  });
  issues[0].comments.totalCount = 1;
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 1,
            node: "C_self",
            sender: "U_1",
            reason: "created",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);
  expect(owner).toBeTruthy();
});

it("suppresses duplicate recipient emails on delayed Portal webhook echoes while preserving external GitHub alerts", async () => {
  const { request, member, owner, bindings, jobs, mail } = await network();
  const me = await (await request("/me", undefined, member)).json<{ id: string; email: string }>();

  // Member authors issue #1; owner comments and closes via Portal.
  await request("/issues", { title: "Shared", body: "Intro" }, member);
  await worker.queue({ messages: [{ body: jobs.at(-1) as (typeof jobs)[number] }] }, bindings);
  await request("/issues/1", { action: "comment", body: "Reply from owner" }, owner);
  await worker.queue({ messages: [{ body: jobs.at(-1) as (typeof jobs)[number] }] }, bindings);
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);

  // Member reads issue #1 (clearing unread), then GitHub delivers delayed comment webhook echo.
  await request("/issues/1", undefined, member);
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 1,
            node: "C_1",
            sender: "BOT_portal",
            senderLogin: "portal[bot]",
            senderType: "Bot",
            reason: "created",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);

  // Owner closes issue #1 via Portal; member reads it; delayed GitHub closed webhook echo must not re-email.
  await request("/issues/1", { action: "state", state: "CLOSED" }, owner);
  await worker.queue({ messages: [{ body: jobs.at(-1) as (typeof jobs)[number] }] }, bindings);
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(2);
  await request("/issues/1", undefined, member);
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 1,
            node: "I_1",
            sender: "BOT_portal",
            senderLogin: "portal[bot]",
            senderType: "Bot",
            reason: "closed",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(2);

  // After the Portal echo is consumed, a subsequent external GitHub reopen DOES notify the author.
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 1,
            node: "I_1",
            sender: "U_ext",
            senderLogin: "outsider",
            senderType: "User",
            reason: "reopened",
          },
        },
      ],
    },
    bindings,
  );
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(3);
});

it("does not suppress unbound collaborator or other-bot webhook edits during a pending Portal echo window", async () => {
  const { request, member, owner, connect, bindings, jobs, mail, issues, handler } =
    await network();
  await connect();
  const me = await (await request("/me", undefined, member)).json<{ id: string; email: string }>();

  async function deliverWebhook(payload: object) {
    const raw = JSON.stringify(payload);
    const bytes = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      bytes.encode(bindings.WEBHOOK),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.encode(raw)));
    const res = await worker.fetch(
      new Request(`${bindings.ORIGIN}/webhook`, {
        method: "POST",
        body: raw,
        headers: {
          "X-Hub-Signature-256": `sha256=${Array.from(sig, (x) => x.toString(16).padStart(2, "0")).join("")}`,
          "X-GitHub-Delivery": crypto.randomUUID(),
          "X-GitHub-Event": "issues",
        },
      }),
      bindings,
    );
    expect(res.ok).toBe(true);
    const job = jobs.at(-1);
    if (!job) throw Error("Expected queued webhook job");
    await worker.queue({ messages: [{ body: job }] }, bindings);
  }

  // Owner creates and edits issue #1 via Portal, leaving a pending 'edited' echo marker.
  await request("/issues", { title: "Shared", body: "Intro" }, owner);
  await worker.queue({ messages: [{ body: jobs.at(-1) as (typeof jobs)[number] }] }, bindings);
  await request("/issues/1", { action: "edit", body: "Portal edit" }, owner);
  await worker.queue({ messages: [{ body: jobs.at(-1) as (typeof jobs)[number] }] }, bindings);
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(0);

  // Within the 10-minute window, an unbound GitHub collaborator edits issue #1 and mentions @writer.
  issues[0].body = "Collaborator edit for @writer";
  await deliverWebhook({
    repository: { full_name: bindings.REPO },
    issue: { number: 1, node_id: "I_1" },
    action: "edited",
    sender: { node_id: "U_ext", login: "outsider", type: "User" },
  });
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);

  // Member reads issue #1, then another GitHub App bot edits and mentions @writer.
  await request("/issues/1", undefined, member);
  issues[0].body = "Other bot edit for @writer";
  await deliverWebhook({
    repository: { full_name: bindings.REPO },
    issue: { number: 1, node_id: "I_1" },
    action: "edited",
    sender: { node_id: "BOT_other", login: "other-app[bot]", type: "Bot" },
  });
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(2);

  // Neither external edit cleared the echo marker: Portal's own delayed edit echo is still suppressed.
  await request("/issues/1", undefined, member);
  await deliverWebhook({
    repository: { full_name: bindings.REPO },
    issue: { number: 1, node_id: "I_1" },
    action: "edited",
    sender: { node_id: "BOT_portal", login: "portal[bot]", type: "Bot" },
  });
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(2);
  // App bot identity lookup is cached in D1 across bot webhook deliveries.
  expect(handler.appLookups).toBe(1);

  // Even when the unbound collaborator mentions the Portal member who last edited the post,
  // that member is not treated as actingMember and still receives the mention alert.
  await request("/issues", { title: "Owned", body: "Start" }, member);
  await worker.queue({ messages: [{ body: jobs.at(-1) as (typeof jobs)[number] }] }, bindings);
  await request("/issues/2", { action: "edit", body: "Self edit" }, member);
  await worker.queue({ messages: [{ body: jobs.at(-1) as (typeof jobs)[number] }] }, bindings);
  await request("/issues/2", undefined, member);
  issues[1].body = "Collaborator pings @writer";
  await deliverWebhook({
    repository: { full_name: bindings.REPO },
    issue: { number: 2, node_id: "I_2" },
    action: "edited",
    sender: { node_id: "U_ext", login: "outsider", type: "User" },
  });
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(3);
});

it("skips GitHub App identity lookup for third-party bot webhooks without a Portal echo candidate", async () => {
  const { request, member, connect, bindings, mail, issues, handler } = await network();
  await connect();
  const me = await (await request("/me", undefined, member)).json<{ email: string }>();

  issues.push({
    ...root,
    id: "I_bot",
    number: 1,
    title: "Automated alert",
    body: "Please inspect @writer",
    author: { id: "BOT_other", login: "dependabot[bot]" },
    url: "https://github.com/demo/work/issues/1",
    updatedAt: new Date().toISOString(),
  });
  await worker.queue(
    {
      messages: [
        {
          body: {
            kind: "issues",
            number: 1,
            node: "I_bot",
            sender: "BOT_other",
            senderLogin: "dependabot[bot]",
            senderType: "Bot",
            reason: "opened",
          },
        },
      ],
    },
    bindings,
  );
  expect(handler.appLookups).toBe(0);
  expect(mail.filter((m) => m.subject.startsWith("Re:") && m.to === me.email)).toHaveLength(1);
});
