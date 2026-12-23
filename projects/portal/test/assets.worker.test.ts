import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/worker.ts";
import { type Comment, githubFake, page } from "./github-fake.ts";
import { root } from "./network.ts";
import { storage } from "./storage.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("keeps the Drive session private and serves only the requested bytes to Members", async () => {
  const { upload, writes, request, raw } = await storage();
  const path = `/assets/${await upload()}`;
  expect(writes).toEqual(["bytes 0-262143/262145", "bytes 262144-262144/262145"]);
  expect((await request(path)).status).toBe(401);
  const response = await raw(path, { range: "bytes=1-2" });
  expect(response.status).toBe(206);
  expect(response.headers.get("Content-Range")).toBe("bytes 1-2/262145");
  expect(new TextDecoder().decode(await response.arrayBuffer())).toBe("bc");
});
it("detaches without deleting shared bytes and restricts folder management", async () => {
  const { upload, request, member, owner, writes } = await storage();
  const id = await upload();
  const { id: folder } = await (await request("/folders", { name: "Art" }, owner)).json<{
    id: string;
  }>();
  const place = `/assets/${id}`;
  expect((await request(place, { folder }, member)).ok).toBe(true);
  expect((await request(place, { folder: null }, owner)).ok).toBe(true);
  expect((await request("/avatar", { id }, member)).status).toBe(400);
  expect(writes.join("")).not.toContain("trashed");
  expect(await (await request("/files", undefined, member)).json()).toMatchObject({
    folders: [{ name: "Art" }],
    assets: [{ id, folder_id: null }],
  });
});

it("re-resolves expired private attachment signatures without exposing bearer credentials", async () => {
  const { member, handler, request } = await storage();
  let n = 0;
  handler.read = () => ({
    repository: {
      issue: {
        ...root,
        bodyHTML: `<img src="https://private-user-images.githubusercontent.com/1/abc.png?jwt=${++n}">`,
      },
    },
  });
  handler.extra = (url, init) => {
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    return url.endsWith("jwt=1")
      ? new Response(null, { status: 403 })
      : new Response("image", { headers: { "Content-Type": "image/png" } });
  };
  const response = await request("/attachments/issues/1/I_1/0", undefined, member);
  expect(response.status).toBe(200);
  expect(n).toBe(2);
});
function post(id: string, body = "") {
  return { id, body, author: root.author, updatedAt: new Date().toISOString() };
}
function thread(id: string, number: number, body: string, comments: Comment[] = []) {
  return {
    ...post(id, body),
    title: "Walk",
    url: "https://github.com/demo/work/" + number,
    number,
    labels: page([]),
    comments: page(comments),
  };
}
it.each(["body", "totalCount", "pageInfo"])(
  "rejects a scan missing %s from replies even when selected on comments",
  (field) => {
    const { handler } = githubFake();
    const info = "pageInfo{hasNextPage endCursor} totalCount";
    const replies = `${info} nodes{id body}`.replace(
      field === "pageInfo" ? "pageInfo{hasNextPage endCursor}" : field,
      "",
    );
    const comments = `${info} nodes{id body replies(first:100){${replies}}}`;
    const query = `query($id:ID!){node(id:$id){... on Discussion{comments(first:50){${comments}}}}}`;
    expect(() => handler.read(query, { id: "D1" })).toThrow(field);
  },
);

it("scans lightweight pages and follows only overflowing comments and replies", async () => {
  const { upload, issues, discussions, handler, bindings } = await storage();
  const link = bindings.ORIGIN + "/assets/" + (await upload());
  const commentLink = bindings.ORIGIN + "/assets/" + (await upload());
  const replyLink = bindings.ORIGIN + "/assets/" + (await upload());
  for (let i = 1; i <= 51; i++) issues.push(thread("I" + i, i, link));
  for (let i = 1; i <= 5; i++) discussions.push(thread("D" + i, i + 51, link));
  const comments = Array.from({ length: 51 }, (_, i) => post("IC" + i, commentLink));
  issues[50].comments = page(comments);
  // Discussion posts alone must cross the 250-row scan batch boundary.
  const replies = Array.from({ length: 201 }, (_, i) => post("R" + i, replyLink));
  const parents = Array.from({ length: 51 }, (_, i) => ({
    ...post("DC" + i, commentLink),
    replies: page(i === 50 ? replies : []),
  }));
  discussions[0].comments = page(parents);
  const reads = vi.spyOn(handler, "read");
  await worker.scheduled({}, bindings);

  const calls = reads.mock.calls;
  expect(calls).toHaveLength(7);
  const queries = calls.map(([query]) => query);
  expect(queries.filter((q) => q.includes("issues(first:50"))).toHaveLength(2);
  expect(queries.filter((q) => q.includes("discussions(first:50"))).toHaveLength(1);
  expect(queries.join(" ")).not.toMatch(/bodyHTML|reactionGroups|poll|assignees|labels|issueType/);
  expect(
    calls
      .filter(([q]) => q.includes("node(id:"))
      .map(([, v]) => v.id)
      .sort(),
  ).toEqual(["D1", "DC50", "DC50", "I51"]);
  const refs = await bindings.DB.prepare("SELECT node,asset FROM refs").all<{
    node: string;
    asset: string;
  }>();
  const expected = [...issues, ...discussions, ...comments, ...parents, ...replies];
  expect(
    Object.fromEntries(refs.results.map((r) => [r.node, bindings.ORIGIN + "/assets/" + r.asset])),
  ).toEqual(Object.fromEntries(expected.map((p) => [p.id, p.body])));
  expect(refs.results).toHaveLength(expected.length);
});

it.each(["comments", "replies", "duplicate", "threads"])(
  "preserves references and skips collection on an incomplete scan: %s",
  async (fault) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await storage();
    const { bindings, upload, issues, discussions, handler, writes } = f;
    const asset = await upload();
    await upload();
    const comment = { ...post("C"), replies: page([post("R")]) };
    issues.push(thread("I", 1, bindings.ORIGIN + "/assets/" + asset));
    discussions.push(thread("D", 2, "", [comment]));
    const run = () => worker.scheduled({}, bindings);
    await run();
    issues[0].body = "";
    if (fault === "comments") discussions[0].comments.totalCount++;
    if (fault === "replies") comment.replies.totalCount++;
    if (fault === "duplicate") discussions.push(discussions[0]);
    if (fault === "threads") {
      const read = handler.read;
      handler.read = (query, variables) => {
        const result = read(query, variables);
        if (query.includes("discussions("))
          return { repository: { discussions: { ...page(discussions), totalCount: 2 } } };
        return result;
      };
    }
    pastGrace(f);
    await expect(run()).rejects.toThrow();
    expect(await bindings.DB.prepare("SELECT asset FROM refs WHERE node='I'").first("asset")).toBe(
      asset,
    );
    expect(writes.join("")).not.toContain("trashed");
  },
);

type Storage = Awaited<ReturnType<typeof storage>>;
function pastGrace({ bindings }: Storage) {
  vi.setSystemTime(Date.now() + (Number(bindings.GRACE) + 1) * 1000);
}
async function expectProtected(f: Storage, id: string) {
  const check = async () => {
    await worker.scheduled({}, f.bindings);
    expect((await f.raw("/assets/" + id, { range: "bytes=1-2" })).status).toBe(206);
  };
  await check();
  pastGrace(f);
  await check();
  const file = Array.from(f.drive.files.values()).find(
    (file) => file.appProperties.portalId === id,
  );
  expect(file?.trashed).toBe(false);
}

it("protects inline Asset References and starts grace only after a complete scan loses the link", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await storage();
  const { upload, issues, handler, bindings, writes, request, owner } = f;
  const id = await upload();
  issues.push(thread("I", 1, `${bindings.ORIGIN}/assets/${id}`));
  await expectProtected(f, id);

  issues[0].body = "gone";
  const read = handler.read;
  handler.read = (query, variables) => {
    if (query.includes("discussions(")) throw Error("network failure");
    return read(query, variables);
  };
  const run = () => worker.scheduled({}, bindings);
  await expect(run()).rejects.toThrow();
  handler.read = read;
  pastGrace(f);
  await run();
  expect(writes.join("")).not.toContain("trashed");
  pastGrace(f);
  await run();
  expect(writes.join("")).toContain('"trashed":true');
  expect((await request(`/assets/${id}`, undefined, owner)).status).toBe(404);
});
it("keeps a Member's avatar until deactivation and the end of the orphan grace period", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await storage();
  const { upload, request, raw, member, owner, bindings } = f;
  const id = await upload(undefined, { name: "avatar.png", mime: "image/png" });
  const path = `/assets/${id}`;
  const me = await (await request("/me", undefined, member)).json<{ id: string }>();
  expect((await request("/avatar", { id }, member)).status).toBe(200);
  await expectProtected(f, id);

  expect((await request(`/members/${me.id}`, { disable: true }, owner)).status).toBe(200);
  await worker.scheduled({}, bindings);
  const headers = { range: "bytes=1-2", cookie: owner };
  expect((await raw(path, headers)).status).toBe(206);
  pastGrace(f);
  await worker.scheduled({}, bindings);
  expect((await raw(path, headers)).status).toBe(404);
});
it("shares root Files with other Members and keeps the placement through reconciliation", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await storage();
  const { request, login, owner, upload } = f;
  const id = await upload("root");
  const orphan = await upload();
  const invite = await (await request("/invites", { uses: 1, days: 1 }, owner)).json<{
    token: string;
  }>();
  const member = await login("visitor@example.test", invite.token);
  await expectProtected(f, id);
  const trashed = Array.from(f.drive.files.values()).filter((file) => file.trashed);
  expect(trashed.map((file) => file.appProperties.portalId)).toEqual([orphan]);
  expect((await request(`/assets/${orphan}`, undefined, owner)).status).toBe(404);
  expect(await (await request("/files", undefined, member)).json()).toMatchObject({
    assets: [{ id, folder_id: "root" }],
  });
});

it("blocks publishing during a Drive trash claim and recovers ambiguous provider outcomes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { upload, request, bindings, member, drive } = await storage();
    const id = await upload();
    const tick = () => vi.setSystemTime(Date.now() + 90000000);
    const entry = () => worker.scheduled({}, bindings);
    let status = 0;
    drive.controls.drop = true;
    drive.controls.before = async () => {
      status = (
        await request("/issues", { title: "File", body: bindings.ORIGIN + "/assets/" + id }, member)
      ).status;
    };
    tick();
    await expect(entry()).rejects.toThrow();
    expect(status).toBe(409);
    tick();
    await entry();
    expect((await request(`/assets/${id}`, undefined, member)).status).toBe(404);
  } finally {
    vi.useRealTimers();
  }
});
it("supports manual redirect mode without following attachment redirects", async () => {
  const { member, handler, request } = await storage();
  handler.read = () => ({
    repository: {
      issue: {
        ...root,
        bodyHTML:
          '<img src="https://private-user-images.githubusercontent.com/1/abc.png?jwt=test">',
      },
    },
  });
  handler.extra = (url, init) => {
    expect(new Request(url, init).redirect).toBe("manual");
    return new Response(null, { status: 302, headers: { Location: "https://example.test/" } });
  };
  expect((await request("/attachments/issues/1/I_1/0", undefined, member)).status).toBe(502);
});
