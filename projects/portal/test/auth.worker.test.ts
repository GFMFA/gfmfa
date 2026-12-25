import { expect, it } from "vitest";
import { admin, api } from "./fixture.ts";

it("does not disclose private routes before admission", async () => {
  const { request } = await api();
  const response = await request("/members");
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toContain("no-store");
});

it.each(["code", "link"])(
  "preserves the first admin's %s until both names are supplied",
  async (method) => {
    const { request, challenge, mail } = await api();
    const { email, code, name, real } = await challenge();
    const link = new URLSearchParams(mail[0].text.split("#")[1]).get("link");
    const proof = method === "code" ? { email, code } : { email, link };
    const wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 4; i++) {
      expect((await request("/auth/verify", { email, code: wrong })).status).toBe(403);
    }
    for (const fields of [{ name }, { real }, {}]) {
      expect((await request("/auth/verify", { ...proof, ...fields })).status).toBe(400);
    }
    const verify = () => request("/auth/verify", { ...proof, name, real });
    const results = await Promise.all([verify(), verify()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect((await verify()).status).toBe(403);
  },
);

it("returns the same denial for unknown, pending and active emails and exhausts bad proofs", async () => {
  const { request, login, challenge, bindings, mail } = await api();
  const owner = await login();
  await bindings.DB.prepare("DELETE FROM limits").run();
  const active = await challenge();
  const invite = await request("/invites", { uses: 1, days: 1 }, owner);
  const { token } = await invite.json<{ token: string }>();
  const pending = await challenge("pending@example.test", token);
  expect(mail.map((message) => message.to)).toEqual([admin, active.email, pending.email]);
  const wrong = ["000000", "000001", "000002"].find(
    (code) => code !== pending.code && code !== active.code,
  );
  for (const invalid of [
    { code: wrong },
    { link: crypto.randomUUID() },
    { code: "bad", name: "" },
    { link: "bad" },
    {},
  ]) {
    for (const email of ["unknown@example.test", pending.email, active.email]) {
      const response = await request("/auth/verify", { email, ...invalid });
      expect(response.status).toBe(403);
      expect(await response.text()).toBe('{"error":403}');
    }
  }
  for (const input of [pending, active]) {
    expect((await request("/auth/verify", input)).status).toBe(403);
  }
});

it("rejects an expired proof even with attempts left", async () => {
  const { request, challenge, bindings } = await api();
  const { email, code } = await challenge();
  await bindings.DB.prepare("UPDATE challenges SET expires=0").run();
  expect((await request("/auth/verify", { email, code })).status).toBe(403);
  expect(await bindings.DB.prepare("SELECT attempts FROM challenges").first("attempts")).toBe(4);
});

it.each(["code", "link", "concurrent code and link"])(
  "signs in a returning Member only once without either name via %s",
  async (method) => {
    const { login, request, challenge, mail, bindings } = await api();
    await login();
    await bindings.DB.prepare("DELETE FROM limits").run();
    const { email, code } = await challenge();
    const params = new URLSearchParams(mail[1].text.split("#")[1]);
    expect(params.get("mode")).toBe("login");
    const byCode = () => request("/auth/verify", { email, code });
    const byLink = () => request("/auth/verify", { email, link: params.get("link") });
    if (method === "code" || method === "link") {
      const response = await (method === "code" ? byCode() : byLink());
      expect(response.status).toBe(200);
      const cookie = response.headers.get("set-cookie") ?? "";
      expect(await (await request("/me", undefined, cookie)).json()).toMatchObject({
        email,
        notify: 1,
      });
      expect((await byCode()).status).toBe(403);
      expect((await byLink()).status).toBe(403);
    } else {
      const results = await Promise.all([byCode(), byLink()]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
      expect(results.find((r) => r.ok)?.headers.get("set-cookie")).toContain("__Host-portal");
    }
  },
);

it.each(["before verification", "after consumption"])(
  "denies sign-in when a Member is disabled %s",
  async (when) => {
    const { request, login, challenge, bindings } = await api();
    const owner = await login();
    const { token } = await (await request("/invites", { uses: 1, days: 1 }, owner)).json<{
      token: string;
    }>();
    const email = "leaving@example.test";
    const cookie = await login(email, token);
    const member = await (await request("/me", undefined, cookie)).json<{ id: string }>();
    await bindings.DB.prepare("DELETE FROM limits").run();
    const { code } = await challenge(email);
    if (when === "before verification") {
      await request(`/members/${member.id}`, { disable: true }, owner);
    } else {
      await bindings.DB.prepare(
        `CREATE TRIGGER deactivate AFTER DELETE ON challenges BEGIN
           UPDATE members SET status='disabled' WHERE email=OLD.email;
         END`,
      ).run();
    }
    const result = await request("/auth/verify", { email, code });
    expect(result.status).toBe(403);
    expect(result.headers.has("set-cookie")).toBe(false);
  },
);

it("requires single-use email proof, enables notifications by default, and revokes a signed-out session", async () => {
  const { request, challenge, mail } = await api();
  const input = await challenge();
  expect(input.code).toMatch(/^\d{6}$/);
  expect(mail[0].text).toContain("https://portal.test/#");
  const r = await request("/auth/verify", input);
  const cookie = r.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/Secure/i);
  expect((await request("/auth/verify", input)).status).toBe(403);
  expect(await (await request("/me", undefined, cookie)).json()).toMatchObject({
    role: "admin",
    notify: 1,
  });
  expect(
    (await request("/profile", { name: "Example", real: "Member", notify: false }, cookie)).ok,
  ).toBe(true);
  expect(await (await request("/me", undefined, cookie)).json()).toMatchObject({ notify: 0 });
  await request("/logout", {}, cookie);
  expect((await request("/me", undefined, cookie)).status).toBe(401);
});

it("uses the invited Member's own real name even if the admin sends one", async () => {
  const { login, request, challenge } = await api();
  const owner = await login();
  const { token } = await (
    await request("/invites", { uses: 1, days: 1, real: "Not mine" }, owner)
  ).json<{ token: string }>();
  const input = await challenge("new@example.test", token);
  expect((await request("/auth/verify", { ...input, real: undefined })).status).toBe(400);
  const response = await request("/auth/verify", input);
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(await (await request("/me", undefined, cookie)).json()).toMatchObject({
    name: input.name,
    real: input.real,
    notify: 1,
  });
  expect((await request("/auth/verify", input)).status).toBe(403);
});

it("admits one verified recipient atomically and removes all access on deactivation", async () => {
  const { login, request, challenge, bindings } = await api();
  const owner = await login();
  const post = (path: string, body: unknown) => request(path, body, owner);
  const invite = await (await post("/invites", { uses: 1, days: 2 })).json<{ token: string }>();
  const a = await challenge("a@example.test", invite.token);
  const b = await challenge("b@example.test", invite.token);
  const results = await Promise.all([a, b].map((input) => request("/auth/verify", input)));
  expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
  const remaining = await bindings.DB.prepare("SELECT email, attempts FROM challenges").all();
  expect(remaining.results).toEqual([{ email: results[0].ok ? b.email : a.email, attempts: 5 }]);
  const success = results.find((r) => r.ok);
  const cookie = success?.headers.get("set-cookie") ?? "";
  const member = await success?.json<{ id: string }>();
  expect((await request("/invites", { uses: 1, days: 2 }, cookie)).status).toBe(403);
  expect((await post(`/members/${member?.id}`, { disable: true })).ok).toBe(true);
  expect((await request("/me", undefined, cookie)).status).toBe(401);
});

it.each(["", "   ", "\t", "\n", "\u00a0", "\u3000", " \t\r\n\u3000"])(
  "rejects whitespace-only Member names in D1 (%j)",
  async (blank) => {
    const { bindings } = await api();
    const insert = bindings.DB.prepare(
      "INSERT INTO members(id,email,name,real,role) VALUES('id',?,?,?,'member')",
    );
    await expect(insert.bind(admin, blank, "Real").run()).rejects.toThrow(
      /CHECK constraint failed/,
    );
    await expect(insert.bind(admin, "Nick", blank).run()).rejects.toThrow(
      /CHECK constraint failed/,
    );
  },
);

it.each(["\t", "\n", "\u3000", "\0", "A\0B"])(
  "rejects invalid names (%j) before activation without consuming the code",
  async (invalid) => {
    const { request, challenge } = await api();
    const input = await challenge();
    for (const field of ["name", "real"]) {
      expect((await request("/auth/verify", { ...input, [field]: invalid })).status).toBe(400);
    }
    expect((await request("/auth/verify", input)).status).toBe(200);
  },
);

it("rejects negative Invite uses in D1", async () => {
  const { bindings } = await api();
  await expect(
    bindings.DB.prepare(
      "INSERT INTO invites(id,digest,role,remaining,expires) VALUES('id','d','member',-1,999999)",
    ).run(),
  ).rejects.toThrow(/CHECK constraint failed/);
});

it("limits Group Leads to their own roster and stores Groups without GitHub team slugs", async () => {
  const { request, login } = await api();
  const owner = await login();
  const make = async (name: string) =>
    (await request("/groups", { name }, owner)).json<{ id: string }>();
  const one = await make("Studio");
  const two = await make("Operations");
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
  const directory = await (await request(`/members?group=${one.id}`, undefined, cookie)).json<{
    members: { id: string }[];
    groups: Record<string, unknown>[];
    roster: { rank: string }[];
  }>();
  expect(directory).toMatchObject({ members: [{ id: me.id }], roster: [{ rank: "lead" }] });
  expect("slug" in directory.groups[0]).toBe(false);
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
  expect(await bindings.DB.prepare("SELECT attempts FROM challenges").first("attempts")).toBe(5);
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
