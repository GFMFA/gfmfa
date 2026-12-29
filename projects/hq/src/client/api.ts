import { useCallback, useEffect, useState } from "react";
import type { Calls } from "../http.ts";

export class NetworkError extends Error {}

export class HttpError extends Error {
  status: number;
  suggestedName?: string;
  constructor(status: number, message: string, suggestedName?: string) {
    super(message);
    this.status = status;
    this.suggestedName = suggestedName;
  }

  static async from(response: Response, fallback = "服务暂时不可用，请稍后重试。") {
    if (!response.headers.get("content-type")?.includes("application/json"))
      return new HttpError(response.status, fallback);
    try {
      const body = await response.json<{ error: string; suggestedName?: string }>();
      return new HttpError(response.status, body.error || fallback, body.suggestedName);
    } catch {
      // The body may contain private content. Keep the status for access checks.
      console.warn("Unreadable HQ error response.", response.status);
      return new HttpError(response.status, fallback);
    }
  }
}

export async function call<K extends keyof Calls>(
  name: K,
  input: Calls[K]["input"],
): Promise<Calls[K]["output"]> {
  let response: Response;
  try {
    response = await fetch(`/api/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  } catch {
    throw new NetworkError("网络连接中断，请检查网络后重试。");
  }
  if (response.status === 401) window.dispatchEvent(new Event("hq-session-ended"));
  if (!response.ok) throw await HttpError.from(response);
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("服务暂时不可用，请稍后重试。");
  if (["acknowledge", "follow", "trash", "erase", "archive", "leave"].includes(name))
    window.dispatchEvent(new Event("hq-attention"));
  return response.json<Calls[K]["output"]>();
}

export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

export function useLoad<K extends keyof Calls>(
  name: K,
  input: Calls[K]["input"],
  accept?: (value: Calls[K]["output"]) => boolean,
) {
  const encoded = JSON.stringify(input);
  const [loaded, setData] = useState<{
    key: string;
    request: Calls[K]["input"];
    data: Calls[K]["output"];
  }>();
  // Sort and filter changes keep the authorized reading in place. A different
  // destination must never offer actions from the previous folder.
  const data =
    loaded?.key === encoded || name === "readPost" || name === "posts" ? loaded?.data : undefined;
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh((v) => v + 1), []);
  useEffect(() => {
    // Reading and unread counts have their own refresh paths. Disclosure and
    // membership confirmations must retain the decision the Member actually saw.
    if (["readPost", "unread", "copyPlan", "selection"].includes(name)) return;
    window.addEventListener("hq-refresh", reload);
    return () => window.removeEventListener("hq-refresh", reload);
  }, [name, reload]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh repeats the same request on a manual retry.
  useEffect(() => {
    let current = true;
    setError("");
    const request: Calls[K]["input"] = JSON.parse(encoded);
    call(name, request).then(
      (result) => {
        if (!current) return;
        if (accept && !accept(result)) return reload();
        setData({ key: encoded, request, data: result });
      },
      (e) => {
        if (!current) return;
        if (e instanceof HttpError && [401, 403, 404].includes(e.status)) setData(undefined);
        setError(e.message);
      },
    );
    return () => {
      current = false;
    };
  }, [name, encoded, refresh, accept, reload]);
  return { data, applied: loaded?.request, ready: loaded?.key === encoded, error, reload };
}
