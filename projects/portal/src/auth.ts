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
  const issued = await sql(
    c,
    "INSERT INTO sessions(token,member,expires) SELECT ?,id,? FROM members WHERE id=? AND status='active'",
    await hash(c.env, token),
    now() + year,
    member,
  ).run();
  if (!issued.meta.changes) deny();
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
  const body = await c.req.json();
  const input = z
    .object({
      email,
      code: z
        .string()
        .regex(/^\d{6}$/)
        .catch(""),
      link: z.uuid().catch(""),
    })
    .parse(body);
  const proof = await hash(c.env, `${input.email}:${input.code}`);
  const link = await hash(c.env, input.link);
  const valid = "expires>? AND attempts>0 AND (proof=? OR link=?)";
  const params = [input.email, now(), proof, link];
  const [, verified] = await c.env.DB.batch<{ link: string; member: string | null }>([
    sql(c, `UPDATE challenges SET attempts=attempts-1 WHERE email=? AND NOT (${valid})`, ...params),
    sql(
      c,
      `SELECT link, (SELECT id FROM members WHERE email=challenges.email AND status='active') AS member
       FROM challenges WHERE email=? AND ${valid}`,
      ...params,
    ),
  ]);
  const challenge = verified.results[0];
  if (!challenge) deny();

  // Pin the write to this challenge even if a new code was sent after verification.
  const current = "email=? AND link=? AND expires>? AND attempts>0";
  const match = [input.email, challenge.link, now()];
  if (challenge.member) {
    const consumed = await sql(c, `DELETE FROM challenges WHERE ${current}`, ...match).run();
    if (!consumed.meta.changes) deny();
    return session(c, challenge.member);
  }

  const { name, real } = z.object({ name: title, real: title }).parse(body);
  const key = id();
  // Only a successful insert consumes the challenge and applies Invite defaults.
  const admission =
    input.email === c.env.OWNER
      ? sql(
          c,
          `INSERT INTO members(id,email,name,real,role)
           SELECT ?,email,?,?,'admin' FROM challenges WHERE ${current}
           ON CONFLICT(email) DO NOTHING`,
          key,
          name,
          real,
          ...match,
        )
      : sql(
          c,
          `INSERT INTO members(id,email,name,real,role,invite)
           SELECT ?,?,?,?,role,id FROM invites
           WHERE digest=(SELECT invite FROM challenges WHERE ${current})
             AND revoked IS NULL AND remaining>0 AND expires>? AND (email IS NULL OR email=?)
           ON CONFLICT(email) DO NOTHING`,
          key,
          input.email,
          name,
          real,
          ...match,
          now(),
          input.email,
        );
  const inserted = await admission.run();
  if (!inserted.meta.changes) deny();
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
