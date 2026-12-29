import type { Env } from "../cloudflare.config.ts";
import { requireThat } from "./database.ts";
import { request } from "./google.ts";

import { mediaType } from "./media-type.ts";

export async function inspectType(env: Env, id: string) {
  const response = await request(env, `files/${encodeURIComponent(id)}?alt=media`, {
    headers: { Range: "bytes=0-63" },
  });
  requireThat(response.ok && response.body, "无法检查文件类型，请重试上传。", 503);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(64);
  let at = 0;
  try {
    while (at < 64) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes.set(value.subarray(0, 64 - at), at);
      at += value.length;
    }
  } finally {
    await reader.cancel();
  }
  return mediaType(bytes.subarray(0, at));
}
