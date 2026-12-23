import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import {
  type C,
  deny,
  email,
  hash,
  id,
  type Member,
  messages,
  now,
  type Portal,
  send,
  sql,
  title,
} from "./core.ts";

const cookie = "__Host-portal";
const year = 365 * 86400;
export async function session(c: C, member: string) {
  const token = id();
  await sql(
    c,
    "INSERT INTO sessions VALUES(?,?,?)",
    await hash(c.env, token),
    member,
    now() + year,
  ).run();
  setCookie(c, cookie, token, {
    httpOnly: true,
    secure: true,
    path: "/",
    sameSite: "Lax",
    maxAge: year,
  });
  return c.json({ id: member });
}
export const auth = new Hono<Portal>();
auth.post("/auth/start", async (c) => {
  const input = z.object({ email, invite: z.string().default("") }).parse(await c.req.json());
  const member = await sql(c, "SELECT status FROM members WHERE email=?", input.email).first();
  const digest = await hash(c.env, input.invite);
  if (
    member?.status !== "active" &&
    (member ||
      (input.email !== c.env.OWNER &&
        !(await sql(
          c,
          "SELECT id FROM invites WHERE digest=? AND revoked IS NULL AND remaining>0 AND expires>? AND (email IS NULL OR email=?)",
          digest,
          now(),
          input.email,
        ).first())))
  )
    return c.json({});
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  const link = id();
  const challenge = await hash(c.env, link);
  const m = messages(c.env);
  const [limit] = await c.env.DB.batch([
    sql(
      c,
      `INSERT INTO limits(key,until,challenge) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET until=excluded.until,challenge=excluded.challenge WHERE until<=?`,
      input.email,
      now() + 60,
      challenge,
      now(),
    ),
    sql(
      c,
      `INSERT OR REPLACE INTO challenges
      SELECT key,?,challenge,?,?,5 FROM limits WHERE key=? AND challenge=?`,
      await hash(c.env, `${input.email}:${code}`),
      digest,
      now() + 600,
      input.email,
      challenge,
    ),
  ]);
  if (!limit.meta.changes) return c.json({});
  try {
    await send(
      c.env,
      input.email,
      `${code} ${m.code}`,
      `${m.signIn} ${c.env.ORIGIN}/#${new URLSearchParams({ email: input.email, link, ...(member ? { mode: "login" } : {}) })}`,
    );
  } catch (error) {
    // A slow failure must not revoke a newer challenge after the cooldown.
    await c.env.DB.batch([
      sql(c, "DELETE FROM limits WHERE key=? AND challenge=?", input.email, challenge),
      sql(c, "DELETE FROM challenges WHERE email=? AND link=?", input.email, challenge),
    ]);
    throw error;
  }
  return c.json({});
});
auth.post("/auth/verify", async (c) => {
  const input = z
    .object({
      email,
      code: z
        .string()
        .regex(/^\d{6}$/)
        .optional(),
      link: z.uuid().optional(),
      name: title.optional(),
      real: title.optional(),
    })
    .parse(await c.req.json());
  const proof = await hash(c.env, `${input.email}:${input.code}`);
  const link = await hash(c.env, input.link ?? "");
  const [, result] = await c.env.DB.batch<{ invite: string }>([
    sql(c, "UPDATE challenges SET attempts=attempts-1 WHERE email=?", input.email),
    sql(
      c,
      "DELETE FROM challenges WHERE email=? AND expires>? AND attempts>=0 AND (proof=? OR link=?) RETURNING invite",
      input.email,
      now(),
      proof,
      link,
    ),
  ]);
  if (!result.results.length) deny();
  const member = await sql(
    c,
    "SELECT id FROM members WHERE email=? AND status='active'",
    input.email,
  ).first<Member>();
  if (member) return session(c, member.id);
  if (!input.name || !input.real) deny();
  const key = id();
  if (input.email !== c.env.OWNER) {
    const inserted = await sql(
      c,
      "INSERT OR IGNORE INTO members(id,email,name,real,role,invite) SELECT ?,?,?,coalesce(real,?),role,id FROM invites WHERE digest=? AND revoked IS NULL AND remaining>0 AND expires>? AND (email IS NULL OR email=?)",
      key,
      input.email,
      input.name,
      input.real,
      result.results[0].invite,
      now(),
      input.email,
    ).run();
    if (!inserted.meta.changes) deny();
  } else
    await sql(
      c,
      "INSERT INTO members(id,email,name,real,role) VALUES(?,?,?,?,'admin')",
      key,
      input.email,
      input.name,
      input.real,
    ).run();
  return session(c, key);
});
export async function identify(c: C) {
  const token = getCookie(c, cookie);
  if (!token) deny(401);
  const digest = await hash(c.env, token);
  const member = await sql(
    c,
    "SELECT m.id,email,name,real,role,summary,phone,contact,notify,avatar,sync_avatar FROM members m JOIN sessions s ON s.member=m.id WHERE token=? AND expires>? AND status='active'",
    digest,
    now(),
  ).first<Member>();
  if (!member) deny(401);
  c.set("session", digest);
  c.set("member", member);
  return member;
}
export const protectedAuth = new Hono<Portal>();
protectedAuth.get("/me", (c) => c.json(c.var.member));
protectedAuth.post("/logout", async (c) => {
  await sql(c, "DELETE FROM sessions WHERE token=?", c.var.session).run();
  deleteCookie(c, cookie, { path: "/", secure: true });
  return c.json({});
});
