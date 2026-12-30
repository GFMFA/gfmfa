import type { Env } from "../cloudflare.config.ts";
import { type Change, parseRows, readConsistent, requireThat, transact } from "./database.ts";
import { ancestors, uniqueName } from "./drive.ts";
import { bounded, inspectType, reserve, start, transmit } from "./google.ts";
import type { Transfer, Upload } from "./records.ts";
import { access, actor, readSpace, writable } from "./scope.ts";
import { opaque } from "./secrets.ts";

const chunkSize = 8388608;
const lease = 24 * 60 * 60 * 1000;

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
  const post = await tx.get("post", input.post);
  requireThat(post && !post.trashed && post.space === input.space);
  requireThat(!post.locked, "帖子已锁定，解锁后可以继续上传。", 409);
}

async function authorize(tx: Change, token: string, input: Upload, renew: boolean) {
  const me = await actor(tx, token);
  writable(await access(tx, me, input.space));
  await destination(tx, input);
  requireThat(!(await tx.get("redacted", `upload:${input.id}`)));
  const old = await tx.get("transfer", input.id);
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
    tx.put("physical", {
      id: physical,
      bytes: input.bytes,
      claim: 0,
      sha256: input.sha256,
      state: "leased",
      expires,
    });
    const row = { ...input, physical, member, uri, offset: 0, expires };
    tx.forget("transfer", input.id);
    tx.put("transfer", row);
    return describe(row);
  });
}

async function current(tx: Change, token: string, id: string, reselected = false) {
  const me = await actor(tx, token);
  const row = await tx.get("transfer", id);
  requireThat(row?.member === me.id);
  writable(await access(tx, me, row.space));
  await destination(tx, row);
  requireThat(
    reselected || row.handle || row.expires > tx.now,
    "上传已过期，请重新选择文件。",
    409,
  );
  return row;
}

async function publish(tx: Change, row: Transfer, mime: string) {
  const asset = await tx.get("physical", row.physical);
  requireThat(asset?.state === "leased");
  const { space, physical, bytes, parent } = row;
  const file = row.kind === "file" ? opaque() : undefined;
  const name = file ? await uniqueName(tx, row) : row.name;
  const handle = opaque();
  tx.put("physical", { ...asset, state: "live" });
  if (file) {
    tx.put("handle", { id: handle, kind: "file", name, space, bytes, physical, mime, owner: file });
    tx.put("item", {
      id: file,
      kind: "file",
      name,
      space,
      parent,
      handle,
      bytes,
      mime,
      creator: row.member,
      created: tx.now,
      version: 1,
    });
  } else if (row.kind === "avatar") {
    requireThat(mime.startsWith("image/"), "请选择 JPEG、PNG、GIF、WebP 或 AVIF 图片。", 400);
    const member = await tx.get("member", row.member);
    requireThat(member?.active);
    if (member.avatar) tx.remove("handle", member.avatar);
    tx.put("handle", {
      id: handle,
      kind: "avatar",
      name,
      space,
      bytes,
      physical,
      mime,
      owner: member.id,
    });
    tx.put("member", { ...member, avatar: handle });
  } else {
    tx.put("handle", {
      id: handle,
      kind: "draft",
      name,
      space,
      bytes,
      physical,
      mime,
      owner: row.member,
      post: row.post,
      expires: tx.now + lease * 7,
    });
  }
  const complete = { ...row, offset: bytes, uri: undefined, file, handle };
  tx.forget("transfer", row.id);
  tx.put("transfer", complete);
  return describe(complete);
}

export async function chunk(env: Env, token: string, id: string, request: Request) {
  const row = await transact(env, (tx) => current(tx, token, id));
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
  const row = await transact(env, (tx) => current(tx, token, input.id, true));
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
      const live = await current(tx, token, row.id);
      if (live.handle || live.offset !== row.offset || live.uri !== row.uri) return describe(live);
      const next = {
        ...live,
        uri: result.uri ?? live.uri,
        offset: result.offset,
        expires: tx.now + lease,
      };
      tx.put("transfer", next);
      return describe(next);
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
    const live = await current(tx, token, row.id);
    if (live.handle) return describe(live);
    requireThat(row.physical === live.physical);
    return publish(tx, live, mime);
  });
}

async function outstanding(tx: Change, token: string, space: string) {
  const me = await actor(tx, token);
  await access(tx, me, space);
  return tx.list(
    "transfer",
    `space=? AND member_ref=? AND handle_ref IS NULL AND sub_kind='file'`,
    space,
    me.id,
  );
}

export async function pending(env: Env, token: string, { space }: { space: string }) {
  return readConsistent(env, async (r) => {
    const [actorRes, spaceRes, pendingRes] = await r.batch([
      r.actor(token),
      r.getStmt("space", space),
      r.sql(
        `SELECT t.data FROM current s
         JOIN current m ON m.kind='member' AND m.id=s.member_ref
         JOIN current t ON t.kind='transfer' AND t.space=? AND t.member_ref=m.id
           AND t.handle_ref IS NULL AND t.sub_kind='file'
         WHERE s.kind='session' AND s.id=? AND s.expires>? AND m.active=1`,
        space,
        token,
        r.now,
      ),
    ]);
    readSpace(actorRes, spaceRes);
    return parseRows<Transfer>(pendingRes).map(describe);
  });
}

export async function closeBatch(
  env: Env,
  token: string,
  { space, batch }: { space: string; batch: string },
) {
  return transact(env, async (tx) => {
    for (const row of await outstanding(tx, token, space)) {
      if (row.batch !== batch) continue;
      tx.forget("transfer", row.id);
      const asset = await tx.get("physical", row.physical);
      if (asset?.state === "leased") tx.put("physical", { ...asset, expires: tx.now });
    }
  });
}
