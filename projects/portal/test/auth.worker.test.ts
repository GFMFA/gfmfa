import { expect, it } from "vitest";
import { admin, api } from "./fixture.ts";

it("does not disclose private routes before admission", async () => {
  const { request } = await api();
  const response = await request("/members");
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toContain("no-store");
});
it("requires single-use email proof and revokes a signed-out session", async () => {
  const { request, challenge, mail } = await api();
  const input = await challenge();
  expect(input.code).toMatch(/^\d{6}$/);
  expect(mail[0].text).toContain("https://portal.test/#");
  const r = await request("/auth/verify", input);
  const cookie = r.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/Secure/i);
  expect((await request("/auth/verify", input)).status).toBe(403);
  expect(await (await request("/me", undefined, cookie)).json()).toMatchObject({ role: "admin" });
  await request("/logout", {}, cookie);
  expect((await request("/me", undefined, cookie)).status).toBe(401);
});
it("admits one verified recipient atomically and removes all access on deactivation", async () => {
  const { login, request, challenge } = await api();
  const owner = await login();
  const post = (path: string, body: unknown) => request(path, body, owner);
  const invite = await (await post("/invites", { uses: 1, days: 2 })).json<{ token: string }>();
  const a = await challenge("a@example.test", invite.token);
  const b = await challenge("b@example.test", invite.token);
  const results = await Promise.all([a, b].map((input) => request("/auth/verify", input)));
  expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
  const success = results.find((r) => r.ok);
  const cookie = success?.headers.get("set-cookie") ?? "";
  const member = await success?.json<{ id: string }>();
  expect((await request("/invites", { uses: 1, days: 2 }, cookie)).status).toBe(403);
  expect((await post(`/members/${member?.id}`, { disable: true })).ok).toBe(true);
  expect((await request("/me", undefined, cookie)).status).toBe(401);
});
it("limits Group Leads to their own roster and never lets them grant leadership", async () => {
  const { request, login } = await api();
  const owner = await login();
  const make = async (name: string) =>
    (await request("/groups", { name }, owner)).json<{ id: string }>();
  const one = await make("Studio"),
    two = await make("Operations");
  const { token } = await (
    await request("/invites", { groups: [one.id], days: 1, uses: 1 }, owner)
  ).json<{ token: string }>();
  const cookie = await login("lead@example.test", token);
  const me = await (await request("/me", undefined, cookie)).json<{ id: string }>();
  const roster = (group_id: string, rank: string, session: string) =>
    request(`/groups/${group_id}/roster`, { member: me.id, rank }, session);
  expect((await roster(one.id, "lead", owner)).ok).toBe(true);
  expect((await roster(two.id, "member", cookie)).status).toBe(403);
  expect((await roster(one.id, "lead", cookie)).status).toBe(403);
  const directory = await (await request(`/members?group=${one.id}`, undefined, cookie)).json();
  expect(directory).toMatchObject({ members: [{ id: me.id }], roster: [{ rank: "lead" }] });
});
it("injects non-ASCII email and UI strings without disclosing private taxonomy", async () => {
  const { bindings, request, mail, login } = await api();
  Object.assign(bindings, {
    LOCALE: JSON.stringify({
      lang: "xx",
      ui: { "Send code": "Ω ↑" },
      taxonomy: { Design: "Δ" },
      code: "Ω",
    }),
  });
  expect(await (await request("/locale")).json()).toEqual({
    ui: { "Send code": "Ω ↑" },
    lang: "xx",
  });
  expect((await request("/taxonomy")).status).toBe(401);
  const cookie = await login();
  expect(mail[0].subject).toMatch(/^[0-9]{6} Ω$/);
  expect(await (await request("/taxonomy", undefined, cookie)).json()).toEqual({ Design: "Δ" });
});
it("rejects revoked invites during verification and reports invalid server configuration", async () => {
  const { request, login, challenge, bindings } = await api();
  const cookie = await login();
  const { id, token } = await (
    await request(
      "/invites",
      { email: "first@example.test", role: "admin", days: 1, uses: 1 },
      cookie,
    )
  ).json<{ id: string; token: string }>();
  const data = await challenge("first@example.test", token);
  await request(`/invites/${id}`, {}, cookie);
  expect((await request("/auth/verify", data)).status).toBe(403);
  Object.assign(bindings, { LOCALE: '{"ui":{"Sign in":5}}' });
  expect((await request("/locale")).status).toBe(500);
});

it("invalidates undelivered codes and permits an immediate retry", async () => {
  const f = await api();
  let code = "";
  const deliver = f.bindings.EMAIL.send;
  f.bindings.EMAIL.send = async ({ subject }) => {
    code = subject.slice(0, 6);
    throw Error("unavailable");
  };
  expect((await f.request("/auth/start", { email: admin })).ok).toBe(false);
  expect(code).toMatch(/^\d{6}$/);
  expect(
    (await f.request("/auth/verify", { email: admin, code, name: "A", real: "Alex" })).status,
  ).toBe(403);
  f.bindings.EMAIL.send = deliver;
  expect(await f.login()).toContain("__Host-portal");
  expect(f.mail).toHaveLength(1);
});

it("removes a rejected email Invite with its Group defaults but keeps other Invites", async () => {
  const f = await api();
  const owner = await f.login();
  const { id } = await (await f.request("/groups", { name: "Design" }, owner)).json<{
    id: string;
  }>();
  const invite = { groups: [id], uses: 1, days: 1 };
  expect((await f.request("/invites", invite, owner)).ok).toBe(true);
  f.providers.faults.email = true;
  const named = { ...invite, email: "artist@example.test" };
  expect((await f.request("/invites", named, owner)).ok).toBe(false);
  expect(await (await f.request("/invites", undefined, owner)).json()).toMatchObject([
    { email: null },
  ]);
  f.providers.faults.email = false;
  const { token } = await (await f.request("/invites", named, owner)).json<{ token: string }>();
  const cookie = await f.login(named.email, token);
  expect(await (await f.request("/members?group=" + id, undefined, cookie)).json()).toMatchObject({
    members: [{ email: named.email }],
  });
});
