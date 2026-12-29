import type { Calls } from "../http.ts";
import { call } from "./api.ts";

export type Progress = Calls["begin"]["output"];
export type Input = Calls["begin"]["input"];
const chunk = 8388608;

function hex(data: ArrayBuffer) {
  return Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, "0")).join("");
}

export async function hash(file: File): Promise<string> {
  if (file.size <= chunk)
    return hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  const worker = new Worker(new URL("./hash.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<string>((resolve, reject) => {
      worker.onmessage = (event) => resolve(hex(event.data));
      worker.onerror = () => reject(new Error("无法读取文件，请重新选择。"));
      worker.postMessage(file);
    });
  } finally {
    worker.terminate();
  }
}

export async function relay(file: File, start: Progress, progress: (bytes: number) => void) {
  let item = start;
  while (!item.complete) {
    const end = Math.min(item.bytes, item.offset + chunk);
    const response = await fetch(`/upload/${item.id}`, {
      method: "PUT",
      body: file.slice(item.offset, end),
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Range": `bytes ${item.offset}-${end - 1}/${item.bytes}`,
      },
    }).catch(() => {
      throw new Error("网络连接中断，请检查网络后重试。");
    });
    if (response.status === 401) window.dispatchEvent(new Event("hq-session-ended"));
    if (!response.ok)
      throw new Error(
        (await response.json<{ error: string }>().catch(() => undefined))?.error ||
          "上传中断，请重试上传。",
      );
    const next = await response.json<Progress>();
    if (!next.complete && next.offset <= item.offset) throw new Error("上传中断，请重试上传。");
    item = next;
    progress(item.offset);
  }
  return item;
}

export async function send(file: File, request: Input, progress: (bytes: number) => void) {
  const start = await call("begin", request);
  return relay(file, start, progress);
}
