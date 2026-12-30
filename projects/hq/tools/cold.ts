import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { type FileHandle, open, unlink } from "node:fs/promises";
import type { Manifest, Snapshot } from "../src/operations/backup.ts";

const maxFrame = 8 * 1024 * 1024;
function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
function verify(text: string, hash: string) {
  if (digest(text) !== hash) throw new Error("Backup checksum mismatch. Obtain a new copy.");
  return text;
}

async function writeFrame(out: FileHandle, key: Buffer, index: number, text: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`HQ1:${index}`));
  const body = Buffer.concat([
    iv,
    cipher.update(text, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  if (body.length > maxFrame) throw new Error("Backup part exceeds the archive limit.");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  await out.writeFile(Buffer.concat([length, body]));
}

export async function saveCold(
  file: string,
  key: Buffer,
  receipt: Snapshot,
  read: (name: string) => Promise<string>,
) {
  const manifest = verify(await read(receipt.key), receipt.hash);
  const info: Manifest = JSON.parse(manifest);
  const out = await open(file, "wx", 0o600);
  try {
    try {
      await writeFrame(out, key, 0, JSON.stringify({ receipt, manifest }));
      for (const [i, part] of info.parts.entries()) {
        await writeFrame(out, key, i + 1, verify(await read(part.key), part.hash));
      }
      await out.sync();
    } finally {
      await out.close();
    }
  } catch (error) {
    await unlink(file);
    throw error;
  }
}

async function exact(input: FileHandle, size: number) {
  const buffer = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await input.read(buffer, offset, size - offset, null);
    if (!bytesRead) throw new Error("Incomplete archive. Obtain an intact copy.");
    offset += bytesRead;
  }
  return buffer;
}

async function readFrame(input: FileHandle, key: Buffer, index: number) {
  const length = (await exact(input, 4)).readUInt32BE();
  if (length < 28 || length > maxFrame) throw new Error("Invalid archive frame. Check the file.");
  const body = await exact(input, length);
  const decipher = createDecipheriv("aes-256-gcm", key, body.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(`HQ1:${index}`));
  decipher.setAuthTag(body.subarray(-16));
  return Buffer.concat([decipher.update(body.subarray(12, -16)), decipher.final()]).toString(
    "utf8",
  );
}

type Write = (name: string, body: string) => Promise<void>;

async function archive(file: string, key: Buffer, write?: Write): Promise<Snapshot> {
  const prefix = `cold/${crypto.randomUUID()}/`;
  const input = await open(file, "r");
  try {
    const { receipt, manifest } = JSON.parse(await readFrame(input, key, 0));
    const info: Manifest = JSON.parse(verify(manifest, receipt.hash));
    if (
      info.version !== 1 ||
      receipt.id !== info.id ||
      receipt.at !== Number(info.at) ||
      receipt.cutoff !== Number(info.cutoff)
    ) {
      throw new Error("Archive identity mismatch. Use the original receipt.");
    }
    for (const [i, part] of info.parts.entries()) {
      const text = verify(await readFrame(input, key, i + 1), part.hash);
      const rows = JSON.parse(text);
      if (!Array.isArray(rows) || rows.length !== part.count)
        throw new Error("Incomplete archive part.");
      if (write) {
        part.key = `${prefix + i}.json`;
        await write(part.key, text);
      }
    }
    if ((await input.read(Buffer.alloc(1))).bytesRead)
      throw new Error("Unexpected trailing data. Check the archive.");
    if (!write) return receipt;
    const staged = JSON.stringify(info);
    const name = `${prefix}manifest.json`;
    await write(name, staged);
    return { ...receipt, key: name, hash: digest(staged) };
  } finally {
    await input.close();
  }
}
export async function checkCold(file: string, key: Buffer) {
  return archive(file, key);
}

export async function stageCold(file: string, key: Buffer, write: Write) {
  await checkCold(file, key);
  return archive(file, key, write);
}
