import type { Env } from "../cloudflare.config.ts";
import { actor } from "./admission.ts";
import { type Change, requireThat, transact } from "./database.ts";
import type { Path } from "./drive.ts";
import { ancestors, uniqueName } from "./drive.ts";
import { resolveHandle } from "./handles.ts";
import { checksum } from "./ledger.ts";
import type { Member } from "./records.ts";
import { access, writable } from "./scope.ts";
import { digest, opaque, same } from "./secrets.ts";

interface Selection extends Path {
  handle: string;
}
interface Choice extends Selection {
  name: string;
  operation: string;
  audience: string;
  confirmed: boolean;
}

async function proposal(tx: Change, key: string, me: Member, input: Selection) {
  const original = await resolveHandle(tx, me, input.handle);
  requireThat(original.kind === "file" || original.kind === "attachment");
  const from = await access(tx, me, original.space);
  const to = await access(tx, me, input.space);
  writable(to);
  await ancestors(tx, input);
  const members = to.private
    ? Object.keys(to.joined)
    : (
        await tx
          .sql("SELECT id FROM current WHERE kind='member' AND json_extract(data,'$.active')")
          .all<{ id: string }>()
      ).results.map((row) => row.id);
  const audience = await digest(
    key,
    "copy",
    me.id,
    original.id,
    from.id,
    String(from.private),
    to.id,
    to.name,
    String(to.private),
    ...members.sort(),
  );
  return {
    original,
    preview: {
      name: original.name,
      destination: to.name,
      wider: from.private && !to.private,
      audience,
    },
  };
}

export async function copyPlan(env: Env, token: string, input: Selection) {
  return transact(
    env,
    async (tx) => (await proposal(tx, env.KEY, await actor(tx, token), input)).preview,
  );
}

export async function copy(env: Env, token: string, input: Choice) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    const key = await checksum(JSON.stringify([me.id, input.operation]));
    const { space, parent } = input;
    const { original, preview } = await proposal(tx, env.KEY, me, input);
    requireThat(same(input.audience, preview.audience), "可见范围已更改，请重新确认。", 409);
    requireThat(
      !preview.wider || input.confirmed,
      "目标空间全员可见。即使原件被永久删除，副本仍会保留。",
      409,
    );
    const retry = await tx.get("copy", key);
    if (retry) {
      requireThat("space" in retry && retry.space === space);
      return { id: retry.file };
    }
    const name = await uniqueName(tx, input);
    const id = opaque();
    const handle = opaque();
    const { bytes, mime, physical } = original;
    tx.put("handle", { id: handle, space, name, kind: "file", owner: id, bytes, mime, physical });
    tx.put("item", {
      id,
      space,
      parent,
      name,
      kind: "file",
      creator: me.id,
      created: tx.now,
      version: 1,
      bytes,
      mime,
      handle,
    });
    tx.put("copy", { id: key, space, file: id });
    return { id };
  });
}
