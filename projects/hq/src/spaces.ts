import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { type Change, requireThat, transact } from "./database.ts";
import { usage } from "./handles.ts";
import {
  access,
  canRead,
  newSpace,
  orphan,
  scrubSpace,
  steward,
  summary,
  writable,
} from "./scope.ts";
import { opaque } from "./secrets.ts";

async function available(tx: Change, name: string, restricted: boolean, except = "") {
  requireThat(name && name !== "广场", "请使用广场以外的空间名称。", 400);
  if (restricted) return;
  const taken = await tx.list(
    "space",
    "id!=? AND json_extract(data,'$.archived') IS NULL AND NOT json_extract(data,'$.private') AND json_extract(data,'$.name')=?",
    except,
    name,
  );
  requireThat(!taken.length, "已有同名空间，请换个名称。", 409);
}

export async function createSpace(
  env: Env,
  token: string,
  input: { name: string; description?: string; private?: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const name = input.name.trim();
    await available(tx, name, !!input.private);
    const space = newSpace(tx, name, me.id, input.private, input.description?.trim());
    tx.put("space", space);
    tx.audit(me.id, "create", space.id, space.id);
    tx.audit(me.id, "appoint", me.id, space.id);
    return { id: space.id };
  });
}

export async function overview(env: Env, token: string, { id }: { id: string }) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await tx.get("space", id);
    requireThat(space && canRead(space, me));
    return {
      ...summary(space, me),
      bytes: steward(space, me) ? await usage(tx, id) : undefined,
      description: space.description,
      version: space.version,
      managers: space.managers,
      members: Object.keys(space.joined),
    };
  });
}

export async function follow(
  env: Env,
  token: string,
  { id, following }: { id: string; following: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, id);
    writable(space);
    requireThat(!space.private && !space.commons);
    if (following === !!space.follows[me.id]) return;
    if (following) space.follows[me.id] = tx.revision + 1;
    else delete space.follows[me.id];
    tx.put("space", space);
  });
}

export async function archive(
  env: Env,
  token: string,
  input: { id: string; archive: boolean; name?: string },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, input.id, true);
    requireThat(!space.commons);
    if (input.archive === !!space.archived) return;
    if (!input.archive) {
      const name = input.name?.trim() || space.name;
      if (name !== space.name) space.version++;
      space.name = name;
      await available(tx, space.name, space.private, space.id);
    }
    if (input.archive) space.quietThrough = tx.revision + 1;
    space.archived = input.archive ? tx.now : undefined;
    tx.put("space", space);
    tx.audit(me.id, input.archive ? "archive" : "unarchive", space.id, space.id);
  });
}

export async function editSpace(
  env: Env,
  token: string,
  input: { id: string; name: string; description?: string; version: number },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, input.id, true);
    writable(space);
    requireThat(input.version === space.version, "空间资料已更新，请先复制改动，再刷新页面。", 409);
    const name = input.name.trim();
    if (space.commons) requireThat(name === space.name);
    else await available(tx, name, space.private, space.id);
    tx.put("space", {
      ...space,
      version: space.version + 1,
      name,
      description: input.description?.trim() ?? "",
    });
    tx.audit(me.id, "edit-space", space.id, space.id);
  });
}

export async function membership(
  env: Env,
  token: string,
  { id, member, add }: { id: string; member: string; add: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, id, true);
    requireThat(space.private && (await tx.get("member", member))?.active);
    if (!!space.joined[member] === add) return;
    if (add) {
      writable(space);
      space.joined[member] = tx.revision + 1;
      tx.put("notice", {
        id: opaque(),
        recipient: member,
        kind: "admit",
        space: id,
        revision: tx.revision + 1,
        at: tx.now,
      });
    } else {
      requireThat(me.id !== member);
      delete space.joined[member];
      if (space.managers.includes(member)) tx.audit(me.id, "dismiss", member, id);
      space.managers = space.managers.filter((m) => m !== member);
      tx.effects.push({ kind: "remove", subject: member, space: id });
    }
    tx.put("space", space);
    tx.audit(me.id, add ? "add" : "remove", member, id);
  });
}

export async function leave(
  env: Env,
  token: string,
  { id, confirm }: { id: string; confirm?: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, id);
    requireThat(space.private);
    delete space.joined[me.id];
    if (space.managers.includes(me.id)) tx.audit(me.id, "step-down", me.id, id);
    space.managers = space.managers.filter((manager) => manager !== me.id);
    if (!Object.keys(space.joined).length) {
      requireThat(confirm, "退出后此私密空间将永久无法访问，请确认退出。", 409);
      orphan(tx, me.id, space);
    } else requireThat(space.managers.length, "请先将另一位成员设为空间负责人。", 409);
    tx.put("space", space);
    tx.effects.push({ kind: "remove", subject: me.id, space: id });
    tx.audit(me.id, "leave", me.id, id);
  });
}

export async function manager(
  env: Env,
  token: string,
  { id, member, appoint }: { id: string; member: string; appoint: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await access(tx, me, id, true);
    const target = await tx.get("member", member);
    requireThat(target && canRead(space, target));
    if (appoint === space.managers.includes(member)) return;
    if (appoint) space.managers.push(member);
    else space.managers = space.managers.filter((m) => m !== member);
    requireThat(!space.private || space.managers.length, "请先将另一位成员设为空间负责人。", 409);
    tx.put("space", space);
    tx.effects.push({ kind: "manager", subject: member, space: id, appoint });
    const event = appoint ? "appoint" : member === me.id ? "step-down" : "dismiss";
    tx.audit(me.id, event, member, id);
  });
}

export async function orphans(env: Env, token: string) {
  return transact(env, async (tx) => {
    requireThat((await actor(tx, token)).orgAdmin);
    const spaces = await tx.list("space", "json_extract(data,'$.orphaned') IS NOT NULL");
    return Promise.all(
      spaces.map(async (space) => ({
        id: space.id,
        created: space.created,
        orphaned: space.orphaned ?? 0,
        bytes: await usage(tx, space.id),
      })),
    );
  });
}

export async function dispose(
  env: Env,
  token: string,
  { id, blind, confirm }: { id: string; blind: boolean; confirm: boolean },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const space = await tx.get("space", id);
    requireThat(confirm && space?.archived && !space.commons);
    requireThat(blind ? me.orgAdmin && space.orphaned : steward(space, me));
    scrubSpace(tx, id);
    tx.effects.push({ kind: "dispose", subject: id });
    if (blind || !space.private) tx.audit(me.id, blind ? "dispose-orphan" : "dispose-open", id);
  });
}

async function candidates(tx: Change, token: string, id: string) {
  const me = await actor(tx, token);
  const space = await access(tx, me, id, true);
  requireThat(!space.private && !space.commons);
  writable(space);
  const active = (await tx.list("member", "json_extract(data,'$.active')")).map((m) => m.id);
  const { results } = await tx
    .sql(
      `SELECT DISTINCT json_extract(e.data,'$.author') AS author FROM current e
   WHERE e.kind='entry' AND json_extract(e.data,'$.space')=?
     AND NOT EXISTS (SELECT 1 FROM current t WHERE t.kind='trash' AND
       t.id IN (e.id,json_extract(e.data,'$.post')) AND json_extract(t.data,'$.expires')<=?)
   UNION SELECT json_extract(i.data,'$.creator') AS author FROM current i
     LEFT JOIN current r ON r.kind='recycled' AND r.id=json_extract(i.data,'$.removed')
     WHERE i.kind='item' AND json_extract(i.data,'$.space')=?
     AND (r.id IS NULL OR json_extract(r.data,'$.expires')>?)`,
      id,
      tx.now,
      id,
      tx.now,
    )
    .all<{ author: string }>();
  const contributors = active.filter((m) => results.some((row) => row.author === m));
  const selected = active.filter(
    (m) => space.managers.includes(m) || space.follows[m] || contributors.includes(m),
  );
  return { me, space, active, selected, contributors };
}

export async function selection(env: Env, token: string, { id }: { id: string }) {
  return transact(env, async (tx) => {
    const { selected, space, contributors } = await candidates(tx, token, id);
    return { selected, contributors, managers: space.managers };
  });
}

export async function makePrivate(
  env: Env,
  token: string,
  {
    id,
    members,
    managers,
    excluded: confirmed,
  }: { id: string; members: string[]; managers: string[]; excluded: string[] },
) {
  return transact(env, async (tx) => {
    const { space, me, active, contributors } = await candidates(tx, token, id);
    const excluded = contributors.filter((m) => !members.includes(m));
    if (confirmed.length !== excluded.length || excluded.some((m) => !confirmed.includes(m)))
      return { excluded };
    requireThat(
      new Set(members).size === members.length && new Set(managers).size === managers.length,
    );
    requireThat(
      members.every((m) => active.includes(m)),
      "成员名单有变化，请重新选择。",
      409,
    );
    requireThat(
      managers.length && managers.every((m) => members.includes(m)),
      "请在所选成员中指定至少一位空间负责人。",
      409,
    );
    const joined = Object.fromEntries(members.map((m) => [m, tx.revision + 1]));
    tx.put("space", { ...space, private: true, managers, joined, follows: {} });
    tx.effects.push({ kind: "private", subject: id, members, managers });
    tx.audit(me.id, "make-private", id, id);
    for (const prior of space.managers) {
      if (!managers.includes(prior))
        tx.audit(me.id, prior === me.id ? "step-down" : "dismiss", prior, id);
    }
    for (const member of managers) {
      if (!space.managers.includes(member)) tx.audit(me.id, "appoint", member, id);
    }
    for (const member of members) {
      tx.audit(me.id, "add", member, id);
      if (member !== me.id)
        tx.put("notice", {
          id: opaque(),
          kind: "admit",
          recipient: member,
          space: id,
          at: tx.now,
          revision: tx.revision + 1,
        });
    }
  });
}
