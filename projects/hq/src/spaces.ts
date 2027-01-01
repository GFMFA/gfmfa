import type { Env } from "../cloudflare.config.ts";
import {
  type Change,
  readConsistent,
  requireActor,
  requireThat,
  tagRead,
  transact,
} from "./database.ts";
import { USAGE_SQL } from "./handles.ts";
import {
  access,
  actor,
  canRead,
  insertSpace,
  loadMember,
  loadSpace,
  memberTx,
  newSpace,
  orphan,
  readSpace,
  scrubSpace,
  singleSpaceStmts,
  spaceTx,
  steward,
  summary,
  writable,
} from "./scope.ts";
import { opaque } from "./secrets.ts";

async function available(tx: Change, name: string, restricted: boolean, except = "") {
  requireThat(name && name !== "广场", "请使用广场以外的空间名称。", 400);
  if (restricted) return;
  const taken = await tx
    .sql(
      "SELECT 1 FROM spaces WHERE id != ? AND archived_at IS NULL AND is_private = 0 AND name = ? LIMIT 1",
      except,
      name,
    )
    .first();
  requireThat(!taken, "已有同名空间，请换个名称。", 409);
}

export async function createSpace(
  env: Env,
  token: string,
  input: { name: string; description?: string; private?: boolean },
) {
  return memberTx(env, token, async (tx, me) => {
    const name = input.name.trim();
    await available(tx, name, !!input.private);
    const space = newSpace(tx, name, me.id, input.private, input.description?.trim());
    insertSpace(tx, space);
    tx.audit(me.id, "create", space.id, space.id);
    tx.audit(me.id, "appoint", me.id, space.id);
    return { id: space.id };
  });
}

export async function overview(
  env: Env,
  token: string,
  { id, usage = true }: { id: string; usage?: boolean },
) {
  return readConsistent(env, async (r) => {
    const statements = [r.actor(token), ...singleSpaceStmts(r, id)];
    if (usage) statements.push(r.sql(USAGE_SQL, id, r.now, r.now));
    const res = await r.batch(statements);
    const { me, space } = readSpace(r, res[0], [res[1], res[2], res[3], res[4]]);
    const info = summary(space, me);
    return tagRead(
      {
        ...info,
        bytes:
          usage && info.steward
            ? ((res[5].results[0] as { bytes: number } | undefined)?.bytes ?? 0)
            : undefined,
        description: space.description,
        version: space.version,
        managers: space.managers,
        members: Object.keys(space.joined),
      },
      r.revision,
      r.token,
    );
  });
}

export async function follow(
  env: Env,
  token: string,
  { id, following }: { id: string; following: boolean },
) {
  return spaceTx(env, token, id, { write: true }, async (tx, me, space) => {
    requireThat(!space.private && !space.commons);
    if (following === !!space.follows[me.id]) return;
    if (following) {
      tx.writes.push(
        tx.sql(
          "INSERT OR REPLACE INTO space_follows(space_id, member_id, followed_at) VALUES (?, ?, ?)",
          id,
          me.id,
          tx.mark,
        ),
      );
    } else {
      tx.writes.push(
        tx.sql("DELETE FROM space_follows WHERE space_id = ? AND member_id = ?", id, me.id),
      );
    }
    tx.writes.push(
      tx.sql(
        "UPDATE spaces SET state_version = state_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
        tx.mark,
        id,
      ),
    );
  });
}

export async function archive(
  env: Env,
  token: string,
  input: { id: string; archive: boolean; name?: string },
) {
  return spaceTx(env, token, input.id, { manage: true }, async (tx, me, space) => {
    requireThat(!space.commons);
    if (input.archive === !!space.archived) return;
    if (input.archive) {
      tx.writes.push(
        tx.sql(
          `UPDATE spaces
           SET archived_at = ?, quiet_through = ?, state_version = state_version + 1,
               updated_at = max(updated_at + 1, ?)
           WHERE id = ?`,
          tx.now,
          tx.mark,
          tx.mark,
          space.id,
        ),
      );
    } else {
      const name = input.name?.trim() || space.name;
      await available(tx, name, space.private, space.id);
      if (name !== space.name) {
        tx.guard("SELECT 1 FROM spaces WHERE id = ? AND version = ?", space.id, space.version);
        tx.writes.push(
          tx.sql(
            `UPDATE spaces
             SET name = ?, version = version + 1, archived_at = NULL,
                 state_version = state_version + 1, updated_at = max(updated_at + 1, ?)
             WHERE id = ?`,
            name,
            tx.mark,
            space.id,
          ),
        );
      } else {
        tx.writes.push(
          tx.sql(
            `UPDATE spaces
             SET archived_at = NULL, state_version = state_version + 1,
                 updated_at = max(updated_at + 1, ?)
             WHERE id = ?`,
            tx.mark,
            space.id,
          ),
        );
      }
    }
    tx.audit(me.id, input.archive ? "archive" : "unarchive", space.id, space.id);
  });
}

export async function editSpace(
  env: Env,
  token: string,
  input: { id: string; name: string; description?: string; version: number },
) {
  return spaceTx(env, token, input.id, { manage: true, write: true }, async (tx, me, space) => {
    requireThat(input.version === space.version, "空间资料已更新，请先复制改动，再刷新页面。", 409);
    tx.guard("SELECT 1 FROM spaces WHERE id = ? AND version = ?", space.id, space.version);
    const name = input.name.trim();
    if (space.commons) requireThat(name === space.name);
    else await available(tx, name, space.private, space.id);
    tx.writes.push(
      tx.sql(
        "UPDATE spaces SET name = ?, description = ?, version = version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
        name,
        input.description?.trim() ?? "",
        tx.mark,
        space.id,
      ),
    );
    tx.audit(me.id, "edit-space", space.id, space.id);
  });
}

export async function membership(
  env: Env,
  token: string,
  { id, member, add }: { id: string; member: string; add: boolean },
) {
  return spaceTx(env, token, id, { manage: true }, async (tx, me, space) => {
    const target = await loadMember(tx, member);
    requireThat(space.private && target?.active);
    if (!!space.joined[member] === add) return;
    if (add) {
      writable(space);
      tx.guard(
        "SELECT 1 FROM members WHERE id = ? AND active = 1 AND auth_version = ?",
        member,
        target.authVersion ?? 1,
      );
      tx.writes.push(
        tx.sql(
          "INSERT INTO space_members(space_id, member_id, joined_at) VALUES (?, ?, ?)",
          id,
          member,
          tx.mark,
        ),
        tx.sql(
          "INSERT INTO notices(id, recipient_id, kind, space_id, target_id, reason, mark, created_at) VALUES (?, ?, 'admit', ?, NULL, NULL, ?, ?)",
          opaque(),
          member,
          id,
          tx.mark,
          tx.now,
        ),
      );
    } else {
      requireThat(me.id !== member);
      tx.writes.push(
        tx.sql("DELETE FROM space_members WHERE space_id = ? AND member_id = ?", id, member),
      );
      if (space.managers.includes(member)) {
        tx.writes.push(
          tx.sql("DELETE FROM space_managers WHERE space_id = ? AND member_id = ?", id, member),
        );
        tx.audit(me.id, "dismiss", member, id);
      }
    }
    tx.writes.push(
      tx.sql(
        "UPDATE spaces SET state_version = state_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
        tx.mark,
        id,
      ),
    );
    tx.audit(me.id, add ? "add" : "remove", member, id);
  });
}

export async function leave(
  env: Env,
  token: string,
  { id, confirm }: { id: string; confirm?: boolean },
) {
  return spaceTx(env, token, id, {}, async (tx, me, space) => {
    requireThat(space.private);
    delete space.joined[me.id];
    const wasManager = space.managers.includes(me.id);
    if (wasManager) tx.audit(me.id, "step-down", me.id, id);
    space.managers = space.managers.filter((manager) => manager !== me.id);
    const becomingOrphan = !Object.keys(space.joined).length;
    if (becomingOrphan) {
      requireThat(confirm, "退出后此私密空间将永久无法访问，请确认退出。", 409);
    } else {
      requireThat(space.managers.length, "请先将另一位成员设为空间负责人。", 409);
    }
    tx.writes.push(
      tx.sql("DELETE FROM space_members WHERE space_id = ? AND member_id = ?", id, me.id),
    );
    if (wasManager) {
      tx.writes.push(
        tx.sql("DELETE FROM space_managers WHERE space_id = ? AND member_id = ?", id, me.id),
      );
    }
    if (becomingOrphan) orphan(tx, me.id, space);
    else
      tx.writes.push(
        tx.sql(
          "UPDATE spaces SET state_version = state_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
          tx.mark,
          id,
        ),
      );
    tx.audit(me.id, "leave", me.id, id);
  });
}

export async function manager(
  env: Env,
  token: string,
  { id, member, appoint }: { id: string; member: string; appoint: boolean },
) {
  return spaceTx(env, token, id, { manage: true }, async (tx, me, space) => {
    const target = await loadMember(tx, member);
    requireThat(target && canRead(space, target));
    if (appoint === space.managers.includes(member)) return;
    if (appoint) {
      tx.guard(
        "SELECT 1 FROM members WHERE id = ? AND active = 1 AND auth_version = ?",
        member,
        target.authVersion ?? 1,
      );
      tx.writes.push(
        tx.sql("INSERT INTO space_managers(space_id, member_id) VALUES (?, ?)", id, member),
      );
    } else {
      const remaining = space.managers.filter((m) => m !== member);
      requireThat(!space.private || remaining.length, "请先将另一位成员设为空间负责人。", 409);
      tx.writes.push(
        tx.sql("DELETE FROM space_managers WHERE space_id = ? AND member_id = ?", id, member),
      );
    }
    tx.writes.push(
      tx.sql(
        "UPDATE spaces SET state_version = state_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
        tx.mark,
        id,
      ),
    );
    const event = appoint ? "appoint" : member === me.id ? "step-down" : "dismiss";
    tx.audit(me.id, event, member, id);
  });
}

export async function orphans(env: Env, token: string) {
  return readConsistent(env, async (r) => {
    const [actorRes, spacesRes] = await r.batch([
      r.actor(token),
      r.sql(
        "SELECT id, created_at AS created, orphaned_at AS orphaned FROM spaces WHERE orphaned_at IS NOT NULL",
      ),
    ]);
    requireThat(requireActor(actorRes).orgAdmin);
    const spaces = spacesRes.results as { id: string; created: number; orphaned: number }[];
    if (!spaces.length) return [];
    const bytesRes = await r.batch(
      spaces.map((space) => r.sql(USAGE_SQL, space.id, r.now, r.now)),
      { verify: true },
    );
    return spaces.map((space, i) => ({
      id: space.id,
      created: space.created,
      orphaned: space.orphaned,
      bytes: (bytesRes[i].results[0] as { bytes: number } | undefined)?.bytes ?? 0,
    }));
  });
}

export async function dispose(
  env: Env,
  token: string,
  { id, blind, confirm }: { id: string; blind: boolean; confirm: boolean },
) {
  return memberTx(env, token, async (tx, me) => {
    const space = await loadSpace(tx, id);
    requireThat(confirm && space?.archived && !space.commons);
    requireThat(blind ? me.orgAdmin && space.orphaned : steward(space, me));
    tx.guard(
      "SELECT 1 FROM spaces WHERE id = ? AND state_version = ?",
      space.id,
      space.stateVersion ?? 1,
    );
    scrubSpace(tx, id);
    if (blind || !space.private) tx.audit(me.id, blind ? "dispose-orphan" : "dispose-open", id);
  });
}

async function candidates(tx: Change, token: string, id: string) {
  const me = await actor(tx, token);
  const space = await access(tx, me, id, true);
  requireThat(!space.private && !space.commons);
  writable(space);
  const active = (
    await tx.sql("SELECT id FROM members WHERE active = 1").all<{ id: string }>()
  ).results.map((m) => m.id);
  const { results } = await tx
    .sql(
      `SELECT DISTINCT e.author_id AS author FROM entries e
       WHERE e.space_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM trash_posts t WHERE t.id IN (e.id, e.post_id) AND t.expires_at <= ?
         )
       UNION
       SELECT i.creator_id AS author FROM drive_items i
       LEFT JOIN trash_items r ON r.id = i.removed_root_id
       WHERE i.space_id = ?
         AND (r.id IS NULL OR r.expires_at > ?)`,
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

function recordPrivateTransition(
  tx: Change,
  me: string,
  space: { id: string; managers: string[] },
  members: string[],
  managers: string[],
) {
  tx.writes.push(
    tx.sql(
      "UPDATE spaces SET is_private = 1, state_version = state_version + 1, updated_at = max(updated_at + 1, ?) WHERE id = ?",
      tx.mark,
      space.id,
    ),
    tx.sql("DELETE FROM space_follows WHERE space_id = ?", space.id),
    tx.sql("DELETE FROM space_managers WHERE space_id = ?", space.id),
    tx.sql("DELETE FROM space_members WHERE space_id = ?", space.id),
  );
  for (const member of managers) {
    tx.writes.push(
      tx.sql("INSERT INTO space_managers(space_id, member_id) VALUES (?, ?)", space.id, member),
    );
  }
  for (const member of members) {
    tx.writes.push(
      tx.sql(
        "INSERT INTO space_members(space_id, member_id, joined_at) VALUES (?, ?, ?)",
        space.id,
        member,
        tx.mark,
      ),
    );
  }
  tx.audit(me, "make-private", space.id, space.id);
  for (const prior of space.managers) {
    if (!managers.includes(prior))
      tx.audit(me, prior === me ? "step-down" : "dismiss", prior, space.id);
  }
  for (const member of managers) {
    if (!space.managers.includes(member)) tx.audit(me, "appoint", member, space.id);
  }
  for (const member of members) {
    tx.audit(me, "add", member, space.id);
    if (member !== me) {
      tx.writes.push(
        tx.sql(
          "INSERT INTO notices(id, recipient_id, kind, space_id, target_id, reason, mark, created_at) VALUES (?, ?, 'admit', ?, NULL, NULL, ?, ?)",
          opaque(),
          member,
          space.id,
          tx.mark,
          tx.now,
        ),
      );
    }
  }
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
    tx.guard(
      "SELECT 1 FROM spaces WHERE id = ? AND content_version = ? AND drive_version = ?",
      space.id,
      space.contentVersion ?? 1,
      space.driveVersion ?? 1,
    );
    tx.guard(
      "SELECT 1 WHERE (SELECT count(*) FROM members WHERE active = 1 AND id IN (SELECT value FROM json_each(?))) = ?",
      JSON.stringify(members),
      members.length,
    );
    recordPrivateTransition(tx, me.id, space, members, managers);
  });
}
