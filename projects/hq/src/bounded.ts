import { Refusal } from "./database.ts";

export async function bounded(source: Response | Request, limit: number) {
  const reader = source.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const bytes = new Uint8Array(limit);
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.byteLength + offset > limit) {
      await reader.cancel();
      throw new Refusal("数据超出长度限制，请重新选择。", 413);
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  return limit === offset ? bytes.buffer : bytes.buffer.slice(0, offset);
}
