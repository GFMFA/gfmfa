import type { Env } from "../cloudflare.config.ts";
import { type Change, readConsistent, requireThat, transact } from "./database.ts";
import { ancestors, uniqueName } from "./drive.ts";
import { bounded, inspectType, reserve, start, transmit } from "./google.ts";
import type { Space, Transfer, Upload } from "./records.ts";
import {
  access,
  actor,
  guardSpaceDrive,
  loadMember,
  readSpace,
  singleSpaceStmts,
  touchSpaceDrive,
  writable,
} from "./scope.ts";
import { opaque } from "./secrets.ts";

const chunkSize = 8388608;
const lease = 24 * 60 * 60 * 1000;

interface TransferRow {
  id: string;
  batch_id: string;
  member_id: string;
  space_id: string;
  parent_id: string | null;
  post_id: string | null;
  kind: Transfer["kind"];
  name: string;
  bytes: number;
  sha256: string;
  physical_id: string;
  uri: string | null;
  offset: number;
  expires_at: number;
  file_id: string | null;
  handle_id: string | null;
}

const TRANSFER_COLS = `id, batch_id, member_id, space_id, parent_id, post_id, kind, name,
  bytes, sha256, physical_id, uri, offset, expires_at, file_id, handle_id`;

function toTransfer(row: TransferRow): Transfer {
  return {
    id: row.id,
    batch: row.batch_id,
    member: row.member_id,
    space: row.space_id,
    parent: row.parent_id ?? undefined,
    post: row.post_id ?? undefined,
    kind: row.kind,
    name: row.name,
    bytes: row.bytes,
    sha256: row.sha256,
    physical: row.physical_id,
    uri: row.uri ?? undefined,
    offset: row.offset,
    expires: row.expires_at,
    file: row.file_id ?? undefined,
    handle: row.handle_id ?? undefined,
  };
}

async function getTransfer(tx: Change, id: string): Promise<Transfer | undefined> {
  const row = await tx
    .sql(`SELECT ${TRANSFER_COLS} FROM upload_transfers WHERE id = ?`, id)
    .first<TransferRow>();
  return row ? toTransfer(row) : undefined;
}

function describe(row: Transfer) {
  const { id, batch, offset, bytes, file, handle, name } = row;
  return {
    id,
    batch,
    name,
    offset,
    bytes,
    file,
    handle,
    complete: !!handle,
    space: row.space,
    parent: row.parent,
    kind: row.kind,
  };
}

async function destination(tx: Change, input: Upload) {
  if (input.kind === "file") {
    requireThat(!input.post);
    return ancestors(tx, input);
  }
  requireThat(!input.parent);
  if (!input.post) return;
  requireThat(input.kind === "attachment");
  const post = await tx
    .sql("SELECT id, space_id, trashed, locked FROM posts WHERE id = ?", input.post)
    .first<{ id: string; space_id: string; trashed: number; locked: number }>();
  requireThat(post && !post.trashed && post.space_id === input.space);
  requireThat(!post.locked, "帖子已锁定，解锁后可以继续上传。", 409);
  tx.guard("SELECT 1 FROM posts WHERE id = ? AND trashed = 0 AND locked = 0", input.post);
}

async function authorize(tx: Change, token: string, input: Upload, renew: boolean) {
  const me = await actor(tx, token);
  writable(await access(tx, me, input.space));
  await destination(tx, input);
  const redacted = await tx
    .sql("SELECT 1 FROM redacted_uploads WHERE upload_id = ? LIMIT 1", input.id)
    .first();
  requireThat(!redacted);
  const old = await getTransfer(tx, input.id);
  if (old) {
    requireThat(
      old.member === me.id &&
        old.space === input.space &&
        old.parent === input.parent &&
        old.post === input.post &&
        old.kind === input.kind,
    );
    requireThat(
      old.sha256 === input.sha256 &&
        old.bytes === input.bytes &&
        old.name === input.name &&
        old.batch === input.batch,
      "文件不匹配，请重新选择原文件。",
      409,
    );
    if (old.handle || old.expires > tx.now) return old;
  } else requireThat(!renew);
  if (input.kind === "file") await uniqueName(tx, input);
}

export async function begin(env: Env, token: string, input: Upload) {
  return allocate(env, token, input, false);
}

async function allocate(env: Env, token: string, input: Upload, renew: boolean) {
  if (input.kind === "avatar")
    requireThat(input.space === "commons" && !input.post && !input.parent);
  const limit = Number(env.MAX_BYTES);
  requireThat(
    input.bytes > 0 && input.bytes <= limit,
    "文件为空或超出单个文件大小限制，请重新选择。",
    413,
  );
  const old = await transact(env, (tx) => authorize(tx, token, input, renew));
  if (old) return describe(old);
  const physical = await reserve(env, input.bytes);
  const uri = await start(env, physical, input.bytes);
  requireThat(typeof uri === "string", "无法建立上传，请重试上传。", 503);
  return transact(env, async (tx) => {
    const again = await authorize(tx, token, input, renew);
    if (again) return describe(again);
    const member = (await actor(tx, token)).id;
    const expires = tx.now + lease;
    tx.writes.push(
      tx.sql(
        `INSERT INTO physical_objects(id, bytes, sha256, state, claim, failures, expires_at, created_at)
         VALUES (?, ?, ?, 'uploading', 0, 0, ?, ?)`,
        physical,
        input.bytes,
        input.sha256,
        expires,
        tx.now,
      ),
      tx.sql(
        `INSERT OR REPLACE INTO upload_transfers(
          id, batch_id, member_id, space_id, parent_id, post_id, kind, name,
          bytes, sha256, physical_id, uri, offset, expires_at, file_id, handle_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL)`,
        input.id,
        input.batch,
        member,
        input.space,
        input.parent ?? null,
        input.post ?? null,
        input.kind,
        input.name,
        input.bytes,
        input.sha256,
        physical,
        uri,
        expires,
      ),
    );
    const row: Transfer = { ...input, physical, member, uri, offset: 0, expires };
    return describe(row);
  });
}

async function current(tx: Change, token: string, id: string, reselected = false) {
  const me = await actor(tx, token);
  const row = await getTransfer(tx, id);
  requireThat(row?.member === me.id);
  const space = await access(tx, me, row.space);
  writable(space);
  await destination(tx, row);
  requireThat(
    reselected || row.handle || row.expires > tx.now,
    "上传已过期，请重新选择文件。",
    409,
  );
  return { row, space };
}

async function publish(tx: Change, row: Transfer, spaceObj: Space, mime: string) {
  const asset = await tx
    .sql("SELECT id, state FROM physical_objects WHERE id = ?", row.physical)
    .first<{ id: string; state: string }>();
  requireThat(asset?.state === "uploading");
  tx.guard("SELECT 1 FROM physical_objects WHERE id = ? AND state = 'uploading'", row.physical);
  tx.guard("SELECT 1 FROM upload_transfers WHERE id = ? AND handle_id IS NULL", row.id);
  const { space, physical, bytes, parent } = row;
  const file = row.kind === "file" ? opaque() : undefined;
  if (file) guardSpaceDrive(tx, spaceObj);
  const name = file ? await uniqueName(tx, row) : row.name;
  const handle = opaque();
  tx.writes.push(tx.sql("UPDATE physical_objects SET state = 'live' WHERE id = ?", physical));
  if (file) {
    tx.writes.push(
      tx.sql(
        `INSERT INTO handles(id, physical_id, bytes, name, mime, kind, owner_id, space_id, post_id, expires_at)
         VALUES (?, ?, ?, ?, ?, 'file', ?, ?, NULL, NULL)`,
        handle,
        physical,
        bytes,
        name,
        mime,
        file,
        space,
      ),
      tx.sql(
        `INSERT INTO drive_items(id, space_id, parent_id, kind, name, handle_id, bytes, mime, creator_id, created_at, removed_root_id, version)
         VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, NULL, 1)`,
        file,
        space,
        parent ?? null,
        name,
        handle,
        bytes,
        mime,
        row.member,
        tx.now,
      ),
    );
    touchSpaceDrive(tx, spaceObj.id);
  } else if (row.kind === "avatar") {
    requireThat(mime.startsWith("image/"), "请选择 JPEG、PNG、GIF、WebP 或 AVIF 图片。", 400);
    const member = await loadMember(tx, row.member);
    requireThat(member?.active);
    tx.guard(
      "SELECT 1 FROM members WHERE id = ? AND active = 1 AND avatar_handle_id IS ?",
      member.id,
      member.avatar ?? null,
    );
    if (member.avatar) tx.writes.push(tx.sql("DELETE FROM handles WHERE id = ?", member.avatar));
    tx.writes.push(
      tx.sql(
        `INSERT INTO handles(id, physical_id, bytes, name, mime, kind, owner_id, space_id, post_id, expires_at)
         VALUES (?, ?, ?, ?, ?, 'avatar', ?, ?, NULL, NULL)`,
        handle,
        physical,
        bytes,
        name,
        mime,
        member.id,
        space,
      ),
      tx.sql(
        "UPDATE members SET avatar_handle_id = ?, updated_at = ? WHERE id = ?",
        handle,
        tx.mark,
        member.id,
      ),
    );
  } else {
    tx.writes.push(
      tx.sql(
        `INSERT INTO handles(id, physical_id, bytes, name, mime, kind, owner_id, space_id, post_id, expires_at)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`,
        handle,
        physical,
        bytes,
        name,
        mime,
        row.member,
        space,
        row.post ?? null,
        tx.now + lease * 7,
      ),
    );
  }
  const complete: Transfer = { ...row, offset: bytes, uri: undefined, file, handle };
  tx.writes.push(
    tx.sql(
      "UPDATE upload_transfers SET offset = ?, uri = NULL, file_id = ?, handle_id = ? WHERE id = ?",
      bytes,
      file ?? null,
      handle,
      row.id,
    ),
  );
  return describe(complete);
}

export async function chunk(env: Env, token: string, id: string, request: Request) {
  const { row } = await transact(env, (tx) => current(tx, token, id));
  if (row.handle) return describe(row);
  const length = Math.min(chunkSize, row.bytes - row.offset);
  const range = `bytes ${row.offset}-${row.offset + length - 1}/${row.bytes}`;
  requireThat(
    row.uri && request.headers.get("Content-Range") === range,
    "上传位置已更新，请继续上传。",
    409,
  );
  const data = await bounded(request, length);
  requireThat(data.byteLength === length, "文件长度有误，请重试上传。", 400);
  return accept(
    env,
    token,
    row,
    await transmit(env, row.physical, row.bytes, row.uri, range, data),
  );
}

export async function resume(env: Env, token: string, input: Upload) {
  const { row } = await transact(env, (tx) => current(tx, token, input.id, true));
  requireThat(
    row.space === input.space &&
      row.kind === input.kind &&
      row.parent === input.parent &&
      row.post === input.post,
  );
  requireThat(
    row.bytes === input.bytes && row.sha256 === input.sha256 && row.name === input.name,
    "文件不匹配，请重新选择原文件。",
    409,
  );
  if (row.handle) return describe(row);
  if (row.expires <= Date.now()) return allocate(env, token, input, true);
  requireThat(row.uri);
  return accept(
    env,
    token,
    row,
    await transmit(
      env,
      row.physical,
      row.bytes,
      row.uri,
      `bytes */${row.bytes}`,
      new ArrayBuffer(0),
    ),
  );
}

async function accept(
  env: Env,
  token: string,
  row: Transfer,
  result: Awaited<ReturnType<typeof transmit>>,
) {
  if ("offset" in result) {
    requireThat(
      result.offset >= 0 && result.offset < row.bytes,
      "网盘未能确认上传进度，请继续上传。",
      503,
    );
    return transact(env, async (tx) => {
      const { row: live } = await current(tx, token, row.id);
      if (live.handle || live.offset !== row.offset || live.uri !== row.uri) return describe(live);
      const nextUri = result.uri ?? live.uri ?? null;
      const nextExpires = tx.now + lease;
      tx.guard(
        "SELECT 1 FROM upload_transfers WHERE id = ? AND handle_id IS NULL AND offset = ?",
        live.id,
        live.offset,
      );
      tx.writes.push(
        tx.sql(
          "UPDATE upload_transfers SET uri = ?, offset = ?, expires_at = ? WHERE id = ?",
          nextUri,
          result.offset,
          nextExpires,
          live.id,
        ),
      );
      return describe({
        ...live,
        uri: nextUri ?? undefined,
        offset: result.offset,
        expires: nextExpires,
      });
    });
  }
  requireThat(
    result.id === row.physical &&
      result.size === String(row.bytes) &&
      result.sha256Checksum === row.sha256,
    "文件校验失败，请重新选择原文件。",
    409,
  );
  const mime = await inspectType(env, result.id);
  return transact(env, async (tx) => {
    const { row: live, space } = await current(tx, token, row.id);
    if (live.handle) return describe(live);
    requireThat(row.physical === live.physical);
    return publish(tx, live, space, mime);
  });
}

export async function pending(env: Env, token: string, { space }: { space: string }) {
  return readConsistent(env, async (r) => {
    const wave = await r.batch([
      r.actor(token),
      ...singleSpaceStmts(r, space),
      r.sql(
        `SELECT t.id, t.batch_id, t.member_id, t.space_id, t.parent_id, t.post_id, t.kind,
          t.name, t.bytes, t.sha256, t.physical_id, t.uri, t.offset, t.expires_at, t.file_id, t.handle_id
         FROM sessions s
         JOIN members m ON m.id = s.member_id
         JOIN upload_transfers t ON t.space_id = ? AND t.member_id = m.id
           AND t.handle_id IS NULL AND t.kind = 'file'
         WHERE s.id = ? AND s.expires_at > ? AND m.active = 1`,
        space,
        token,
        r.now,
      ),
    ]);
    readSpace(r, wave[0], [wave[1], wave[2], wave[3], wave[4]]);
    return (wave[5].results as TransferRow[]).map((row) => describe(toTransfer(row)));
  });
}

export async function closeBatch(
  env: Env,
  token: string,
  { space, batch }: { space: string; batch: string },
) {
  return transact(env, async (tx) => {
    const me = await actor(tx, token);
    await access(tx, me, space);
    const unfinished = `space_id = ? AND member_id = ? AND batch_id = ?
      AND kind = 'file' AND handle_id IS NULL`;
    const scope = [space, me.id, batch];
    const { results } = await tx
      .sql(`SELECT id FROM upload_transfers WHERE ${unfinished}`, ...scope)
      .all<{ id: string }>();

    // A File may finish or join this batch between the read and the commit.
    const selected = `${unfinished} AND upload_transfers.id IN (SELECT value FROM json_each(?))`;
    // Keep each UUID array below D1's 2 MB string limit without splitting the transaction.
    const groupSize = 25_000;
    for (let start = 0; start < results.length; start += groupSize) {
      const ids = results.slice(start, start + groupSize).map((row) => row.id);
      const args = [...scope, JSON.stringify(ids)];
      tx.writes.push(
        tx.sql(
          `UPDATE physical_objects SET expires_at = ?
           FROM upload_transfers
           WHERE physical_objects.id = upload_transfers.physical_id
             AND physical_objects.state = 'uploading' AND ${selected}`,
          tx.now,
          ...args,
        ),
        tx.sql(`DELETE FROM upload_transfers WHERE ${selected}`, ...args),
      );
    }
  });
}
