import type { Env } from "../cloudflare.config.ts";
import { requireThat } from "./database.ts";
import { request } from "./google.ts";

const generic = "application/octet-stream";

// WHATWG image signatures, AVIF FileTypeBox brands and RFC 8118.
// Inspect the immutable object, including after reconciliation of an interrupted upload.
export function mediaType(bytes: Uint8Array) {
  const text = String.fromCharCode(...bytes.subarray(0, 64));
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(text)) return "image/gif";
  if (text.startsWith("RIFF") && text.slice(8, 14) === "WEBPVP") return "image/webp";
  if (text.slice(4, 8) === "ftyp") {
    const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
    for (let i = 8; i + 4 <= Math.min(size, text.length); i += 4) {
      if (i !== 12 && ["avif", "avis"].includes(text.slice(i, i + 4))) return "image/avif";
    }
  }
  if (/^%PDF-\d\.\d/.test(text)) return "application/pdf";
  return generic;
}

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
