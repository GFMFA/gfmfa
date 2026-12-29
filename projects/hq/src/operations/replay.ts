import type { Env } from "../../cloudflare.config.ts";
import { type Change, transact } from "../database.ts";
import type { Effect } from "../ledger.ts";
import { scrubSpace } from "../scope.ts";
import { scrub, scrubItems } from "../trash.ts";
import { OperatorError } from "./error.ts";

async function clearScopes(tx: Change, id: string) {
  for (const space of await tx.list("space")) {
    if (!space.joined[id] && !space.follows[id] && !space.managers.includes(id)) continue;
    delete space.joined[id];
    delete space.follows[id];
    space.managers = space.managers.filter((member) => member !== id);
    tx.put("space", space);
  }
}

// Surviving children had moved out since the last backup. Their current
// destination is unknown. Restore them at the Space root without overwrites.
async function replayFolder(tx: Change, space: string, targets: string[]) {
  const ids = JSON.stringify(targets);
  const spared = await tx.list(
    "item",
    `(json_extract(data,'$.parent') IN (SELECT value FROM json_each(?))
    OR json_extract(data,'$.removed') IN (SELECT value FROM json_each(?)))
  AND id NOT IN (SELECT value FROM json_each(?))`,
    ids,
    ids,
    ids,
  );
  scrubItems(tx, targets);
  if (!spared.length) return;
  const root = await tx.list(
    "item",
    "json_extract(data,'$.space')=? AND json_extract(data,'$.parent') IS NULL",
    space,
  );
  const names = new Set(root.map((item) => item.name));
  for (const item of spared) {
    if (item.space !== space)
      throw new OperatorError("Inconsistent Folder ownership. Check the backup.");
    if (!item.parent || !targets.includes(item.parent)) {
      // The old Trash root went away. Keep the surviving internal path.
      tx.put("item", { ...item, removed: undefined, version: item.version + 1 });
      continue;
    }
    let name = item.name;
    let next = 2;
    while (names.has(name)) name = `${item.name.slice(0, 222)}（${next++}）`;
    names.add(name);
    const removed = item.removed && targets.includes(item.removed) ? undefined : item.removed;
    tx.put("item", { ...item, parent: undefined, name, removed, version: item.version + 1 });
    const inTrash = await tx.get("recycled", item.id);
    if (inTrash) tx.put("recycled", { ...inTrash, parent: undefined });
  }
}

async function replayRebind(
  tx: Change,
  effect: Extract<Effect, { kind: "rebind" }>,
  revision: number,
) {
  const target = effect.subject;

  const member = await tx.get("member", target);
  if (!member) return;
  // An opaque non-address cannot receive a code. Only verified account
  // recovery can replace the binding omitted by the revocation ledger.
  member.email = `unbound:${target}`;
  if (effect.reset) {
    if (member.avatar) tx.forget("handle", member.avatar);
    member.avatar = undefined;
    member.contacts = "";
    member.bio = "";
    member.activation = revision;
    await clearScopes(tx, target);
  }
  tx.forget("member", target);
  tx.put("member", member);
}

async function replayPrivate(
  tx: Change,
  effect: Extract<Effect, { kind: "private" }>,
  revision: number,
) {
  const target = effect.subject;

  const space = await tx.get("space", target);
  if (!space) return;
  const known = await tx.list(
    "member",
    "json_extract(data,'$.active') AND id IN (SELECT value FROM json_each(?))",
    JSON.stringify(effect.members),
  );
  if (
    known.length !== effect.members.length ||
    space.commons ||
    !effect.managers.length ||
    effect.managers.some((m) => !effect.members.includes(m))
  ) {
    throw new OperatorError("Incomplete private roster. Recover the missing access boundary.");
  }
  const joined = Object.fromEntries(effect.members.map((id) => [id, revision]));
  tx.put("space", {
    ...space,
    private: true,
    joined,
    follows: {},
    managers: effect.managers,
  });
}

async function replayDeactivate(tx: Change, effect: Extract<Effect, { kind: "deactivate" }>) {
  const target = effect.subject;

  const member = await tx.get("member", target);
  if (member) {
    if (member.avatar) tx.forget("handle", member.avatar);
    tx.forget("member", target);
    tx.put("member", {
      ...member,
      avatar: undefined,
      active: false,
      orgAdmin: false,
      bio: "",
      contacts: "",
    });
  }
  await clearScopes(tx, target);
}

async function replayManager(tx: Change, effect: Extract<Effect, { kind: "manager" }>) {
  const target = effect.subject;

  const room = await tx.get("space", effect.space);
  if (!room) return;
  const managers = room.managers.filter((m) => m !== target);
  if (effect.appoint) {
    if (!(await tx.get("member", target))?.active || (room.private && !room.joined[target])) {
      throw new OperatorError("Missing manager access boundary. Obtain a newer snapshot.");
    }
    managers.push(target);
  }
  tx.put("space", { ...room, managers });
}

async function replayRemove(
  tx: Change,
  effect: Extract<Effect, { kind: "remove" }>,
  revision: number,
) {
  const target = effect.subject;

  const space = await tx.get("space", effect.space);
  if (!space) return;
  if (!space.private)
    throw new OperatorError(
      `Missing private boundary at revision ${revision}. Keep both hosts paused.`,
    );
  delete space.joined[target];
  space.managers = space.managers.filter((id) => id !== target);
  tx.put("space", space);
}

export async function replay(env: Env, epoch: number, effect: Effect, revision: number) {
  return transact(
    env,
    async (tx) => {
      const generation = await tx.sql("SELECT epoch FROM gate WHERE id=1").first<number>("epoch");
      if (generation !== epoch)
        throw new OperatorError("Recovery fence changed. Check competing writers.");
      const target = effect.subject;
      switch (effect.kind) {
        case "rebind":
          return replayRebind(tx, effect, revision);
        case "dispose":
          return scrubSpace(tx, target);
        case "erase": {
          return scrub(tx, effect);
        }
        case "erase-items": {
          return replayFolder(tx, effect.space, effect.targets);
        }
        case "private":
          return replayPrivate(tx, effect, revision);
        case "orgAdmin": {
          const member = await tx.get("member", target);
          if (member?.active) tx.put("member", { ...member, orgAdmin: effect.orgAdmin });
          return;
        }
        case "deactivate":
          return replayDeactivate(tx, effect);
        case "orphan": {
          const space = await tx.get("space", target);
          if (space)
            tx.put("space", {
              ...space,
              orphaned: effect.at,
              archived: space.archived ?? effect.at,
              joined: {},
              managers: [],
              follows: {},
            });
          return;
        }
        case "manager":
          return replayManager(tx, effect);
        case "remove":
          return replayRemove(tx, effect, revision);
      }
      throw new OperatorError(
        `Unsupported restriction at revision ${revision}. Keep both hosts paused.`,
      );
    },
    true,
  );
}
