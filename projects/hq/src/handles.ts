import { type Change, requireThat } from "./database.ts";
import { attachment as isAttachment } from "./projections.ts";
import type { Entry, Handle, Member } from "./records.ts";
import { access } from "./scope.ts";

export async function resolveHandle(tx: Change, me: Member, id: string) {
  const handle = await tx.get("handle", id);
  requireThat(handle);
  await access(tx, me, handle.space);
  if (handle.kind === "avatar") {
    const profile = await tx.get("member", handle.owner);
    requireThat(profile?.active && profile.avatar === id);
    return handle;
  }
  if (handle.kind === "attachment") {
    const entry = await tx.get("entry", handle.owner);
    requireThat(entry && !entry.trashed);
    const post = await tx.get("post", entry.post);
    requireThat(post && !post.trashed);
    return handle;
  }
  const item = await tx.get("item", handle.owner);
  requireThat(item?.handle === id && !item.removed);
  return { ...handle, name: item.name };
}

export function redact(tx: Change, owners: string[]) {
  const targets = JSON.stringify(owners);
  tx.writes.push(
    tx.sql(
      `INSERT INTO records(kind,id,since,data)
    SELECT 'redacted',id,?,json_object('id',id,'state','REDACTED') FROM current h WHERE kind='handle'
    AND json_extract(data,'$.owner') IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM current r WHERE r.kind='redacted' AND r.id=h.id)`,
      tx.revision + 1,
      targets,
    ),
    tx.sql(
      `INSERT INTO records(kind,id,since,data)
       SELECT 'redacted','upload:'||id,?,json_object('id','upload:'||id,'state','REDACTED')
       FROM current WHERE kind='transfer' AND json_extract(data,'$.handle') IN
         (SELECT id FROM current WHERE kind='redacted' AND since=?)`,
      tx.revision + 1,
      tx.revision + 1,
    ),
    tx.sql(
      `DELETE FROM records WHERE kind='transfer' AND json_extract(data,'$.handle') IN
      (SELECT id FROM current WHERE kind='redacted' AND since=?)`,
      tx.revision + 1,
    ),
    tx.sql(
      `DELETE FROM records WHERE kind='handle' AND id IN (SELECT id FROM current WHERE kind='redacted' AND since=?)`,
      tx.revision + 1,
    ),
  );
}

export async function usage(tx: Change, space: string) {
  return (
    (await tx
      .sql(
        `SELECT coalesce(sum(json_extract(h.data,'$.bytes')),0) AS bytes FROM current h
   LEFT JOIN current i ON i.kind='item' AND i.id=json_extract(h.data,'$.owner')
   LEFT JOIN current r ON r.kind='recycled' AND r.id=json_extract(i.data,'$.removed')
   WHERE h.kind='handle' AND json_extract(h.data,'$.kind') IN ('attachment','file') AND json_extract(h.data,'$.space')=?
    AND (r.id IS NULL OR json_extract(r.data,'$.expires')>?)
    AND NOT EXISTS (SELECT 1 FROM current t WHERE t.kind='trash'
     AND t.id IN (json_extract(h.data,'$.owner'),json_extract(h.data,'$.post'))
     AND json_extract(t.data,'$.expires')<=?)`,
        space,
        tx.now,
        tx.now,
      )
      .first<number>("bytes")) ?? 0
  );
}

export async function claimAttachments(tx: Change, entry: Entry) {
  let firstName: string | undefined;
  for (const block of entry.blocks.filter(isAttachment)) {
    const handle = await tx.get("handle", block.data.handle);
    requireThat(handle && handle.space === entry.space);
    firstName ??= handle.name;
    if (handle.kind === "attachment" && handle.owner === entry.id) continue;
    requireThat(
      handle.kind === "draft" &&
        handle.owner === entry.author &&
        handle.expires &&
        handle.expires > tx.now,
    );
    requireThat(!handle.post || handle.post === entry.post);
    tx.put("handle", {
      ...handle,
      owner: entry.id,
      kind: "attachment",
      post: entry.post,
      expires: undefined,
    });
  }
  return firstName;
}

export type Asset = Pick<Handle, "id" | "name" | "bytes" | "mime">;
export async function assets(tx: Change, entries: Entry[]): Promise<Record<string, Asset>> {
  const ids = entries.flatMap((e) =>
    e.blocks.filter(isAttachment).map((block) => block.data.handle),
  );
  if (!ids.length) return {};
  const handles = await tx.list(
    "handle",
    "id IN (SELECT value FROM json_each(?))",
    JSON.stringify(ids),
  );
  return Object.fromEntries(
    handles
      .filter((h) => h.kind === "attachment" && entries.some((e) => e.id === h.owner))
      .map(({ id, name, bytes, mime }) => [id, { id, name, bytes, mime }]),
  );
}
