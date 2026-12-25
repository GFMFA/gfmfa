import { Hono } from "hono";
import { z } from "zod";
import {
  type C,
  deny,
  email,
  hash,
  id,
  messages,
  now,
  type Portal,
  send,
  sql,
  title,
} from "./core.ts";

export function admin(c: C) {
  if (c.var.member.role !== "admin") deny();
}

const role = z.enum(["admin", "member"]);
export const people = new Hono<Portal>();

people.post("/invites", async (c) => {
  admin(c);
  const data = z
    .object({
      email: email.optional(),
      role: role.default("member"),
      uses: z.int().positive().max(10000),
      days: z.int().positive().max(365),
      groups: z.array(z.uuid()).max(40).default([]),
    })
    .parse(await c.req.json());
  if (!data.email && data.role === "admin") deny();
  const key = id();
  const token = id();
  await c.env.DB.batch([
    sql(
      c,
      "INSERT INTO invites(id,digest,email,role,remaining,expires) VALUES(?,?,?,?,?,?)",
      key,
      await hash(c.env, token),
      data.email ?? null,
      data.role,
      data.email ? 1 : data.uses,
      now() + data.days * 86400,
    ),
    ...data.groups.map((group_id) => sql(c, "INSERT INTO defaults VALUES(?,?)", group_id, key)),
  ]);
  const url = `${c.env.ORIGIN}/#invite=${token}`;
  if (data.email) {
    try {
      await send(c.env, data.email, messages(c.env).invite, url);
    } catch (error) {
      await sql(c, "DELETE FROM invites WHERE id=?", key).run();
      throw error;
    }
  }
  return c.json({ id: key, token, url });
});

people.get("/invites", async (c) => {
  admin(c);
  return c.json(
    (
      await sql(
        c,
        "SELECT id,email,remaining,expires,revoked,role FROM invites ORDER BY expires DESC",
      ).all()
    ).results,
  );
});

people.post("/invites/:id", async (c) => {
  admin(c);
  await sql(c, "UPDATE invites SET revoked=? WHERE id=?", now(), c.req.param("id")).run();
  return c.json({});
});

people.post("/members/:id", async (c) => {
  admin(c);
  const key = c.req.param("id");
  if (key === c.var.member.id) deny();
  const data = z
    .union([z.object({ disable: z.literal(true) }), z.object({ role })])
    .parse(await c.req.json());
  const result =
    "disable" in data
      ? await sql(
          c,
          "UPDATE members SET status='disabled', phone='', contact='', notify=0 WHERE id=? AND status='active'",
          key,
        ).run()
      : await sql(
          c,
          "UPDATE members SET role=? WHERE id=? AND status='active'",
          data.role,
          key,
        ).run();
  if (!result.meta.changes) deny(404);
  return c.json({});
});

people.get("/members", async (c) => {
  const group_id = c.req.query("group") || null;
  const [members, groups, roster] = await c.env.DB.batch([
    sql(
      c,
      `SELECT id,email,real,name,role,summary,phone,contact,avatar,sync_avatar,
         (SELECT login FROM identities WHERE member=members.id) AS login,
         (SELECT avatar FROM identities WHERE member=members.id) AS github_avatar
       FROM members
       WHERE status='active' AND (? IS NULL OR id IN (SELECT member FROM roster WHERE group_id=?))
       ORDER BY name`,
      group_id,
      group_id,
    ),
    sql(c, "SELECT id,name FROM groups ORDER BY name"),
    sql(c, "SELECT group_id,member,rank FROM roster"),
  ]);
  return c.json({ members: members.results, groups: groups.results, roster: roster.results });
});

const profile = z.string().trim().max(500).default("");
people.post("/profile", async (c) => {
  const data = z
    .object({
      name: title,
      real: title,
      summary: profile,
      phone: profile,
      contact: profile,
      notify: z.boolean().default(true),
    })
    .parse(await c.req.json());
  await sql(
    c,
    "UPDATE members SET name=?,real=?,summary=?,phone=?,contact=?,notify=? WHERE id=?",
    data.name,
    data.real,
    data.summary,
    data.phone,
    data.contact,
    data.notify ? 1 : 0,
    c.var.member.id,
  ).run();
  return c.json({});
});

people.post("/groups", async (c) => {
  admin(c);
  const data = z.object({ name: title, id: z.uuid().optional() }).parse(await c.req.json());
  const key = data.id ?? id();
  await sql(
    c,
    "INSERT INTO groups(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name",
    key,
    data.name,
  ).run();
  return c.json({ id: key });
});

people.post("/groups/:id/delete", async (c) => {
  admin(c);
  await sql(c, "DELETE FROM groups WHERE id=?", c.req.param("id")).run();
  return c.json({});
});

people.post("/groups/:id/roster", async (c) => {
  const group_id = c.req.param("id");
  const { member, rank } = z
    .object({ member: z.uuid(), rank: z.enum(["member", "lead", "remove"]) })
    .parse(await c.req.json());
  const isAdmin = c.var.member.role === "admin";
  if (!isAdmin && rank === "lead") deny();
  const leadGuard =
    "EXISTS(SELECT 1 FROM roster WHERE group_id=? AND rank='lead' AND member=?) AND NOT EXISTS(SELECT 1 FROM roster WHERE group_id=? AND member=? AND rank='lead')";

  if (rank === "remove") {
    const result = isAdmin
      ? await sql(c, "DELETE FROM roster WHERE group_id=? AND member=?", group_id, member).run()
      : await sql(
          c,
          `DELETE FROM roster WHERE group_id=? AND member=? AND ${leadGuard}`,
          group_id,
          member,
          group_id,
          c.var.member.id,
          group_id,
          member,
        ).run();
    if (!isAdmin && !result.meta.changes) deny();
  } else {
    const result = isAdmin
      ? await sql(
          c,
          "INSERT OR REPLACE INTO roster SELECT ?,id,? FROM members WHERE id=? AND status='active'",
          group_id,
          rank,
          member,
        ).run()
      : await sql(
          c,
          `INSERT OR REPLACE INTO roster
           SELECT ?,id,? FROM members WHERE id=? AND status='active' AND ${leadGuard}`,
          group_id,
          rank,
          member,
          group_id,
          c.var.member.id,
          group_id,
          member,
        ).run();
    if (!isAdmin && !result.meta.changes) deny();
  }
  return c.json({});
});
