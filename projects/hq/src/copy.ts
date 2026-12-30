import type { Env } from "../cloudflare.config.ts";
import { type Change, requireThat } from "./database.ts";
import type { Path } from "./drive.ts";
import { ancestors, uniqueName } from "./drive.ts";
import { resolveHandle } from "./handles.ts";
import type { Member } from "./records.ts";
import { access, guardSpaceDrive, memberTx, touchSpaceDrive, writable } from "./scope.ts";
import { checksum, digest, opaque, same } from "./secrets.ts";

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
    : (await tx.sql("SELECT id FROM members WHERE active = 1").all<{ id: string }>()).results.map(
        (row) => row.id,
      );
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
    to,
    preview: {
      name: original.name,
      destination: to.name,
      wider: from.private && !to.private,
      audience,
    },
  };
}

export async function copyPlan(env: Env, token: string, input: Selection) {
  return memberTx(env, token, async (tx, me) => (await proposal(tx, env.KEY, me, input)).preview);
}

export async function copy(env: Env, token: string, input: Choice) {
  return memberTx(env, token, async (tx, me) => {
    const key = await checksum(JSON.stringify([me.id, input.operation]));
    const { space, parent } = input;
    const { original, to, preview } = await proposal(tx, env.KEY, me, input);
    guardSpaceDrive(tx, to);
    requireThat(same(input.audience, preview.audience), "可见范围已更改，请重新确认。", 409);
    requireThat(
      !preview.wider || input.confirmed,
      "目标空间全员可见。即使原件被永久删除，副本仍会保留。",
      409,
    );
    const retry = await tx
      .sql("SELECT space_id, file_id, redacted FROM copies WHERE id = ?", key)
      .first<{ space_id: string | null; file_id: string | null; redacted: number }>();
    if (retry) {
      requireThat(!retry.redacted && retry.space_id === space && retry.file_id);
      return { id: retry.file_id };
    }
    const name = await uniqueName(tx, input);
    const id = opaque();
    const handle = opaque();
    const { bytes, mime, physical } = original;
    tx.writes.push(
      tx.sql(
        `INSERT INTO handles(id, physical_id, bytes, name, mime, kind, owner_id, space_id, post_id, expires_at)
         VALUES (?, ?, ?, ?, ?, 'file', ?, ?, NULL, NULL)`,
        handle,
        physical,
        bytes,
        name,
        mime,
        id,
        space,
      ),
      tx.sql(
        `INSERT INTO drive_items(id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version)
         VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, NULL, 1)`,
        id,
        space,
        parent ?? null,
        name,
        handle,
        bytes,
        mime,
        me.id,
        tx.now,
      ),
      tx.sql(
        "INSERT INTO copies(id, space_id, file_id, redacted) VALUES (?, ?, ?, 0)",
        key,
        space,
        id,
      ),
    );
    touchSpaceDrive(tx, to.id);
    return { id };
  });
}
