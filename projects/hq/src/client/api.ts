import { useCallback, useEffect, useRef, useState } from "react";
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

  static async from(response: Response, fallback = "服务暂时不可用，请稍后再试。") {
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

let initialHydration: { name: string; key: string; data: unknown } | undefined;
let currentScope = "";
let lastUnreadRev = 0;

export function seedInitial(entry?: { name: string; key: string; data: unknown }, revision = 0) {
  initialHydration = entry;
  lastUnreadRev = revision;
}

export function clearInitial() {
  initialHydration = undefined;
}

export function acceptUnread(count: number, revision?: number) {
  if (revision !== undefined) {
    if (revision < lastUnreadRev) return;
    lastUnreadRev = revision;
  }
  window.dispatchEvent(new CustomEvent("hq-unread", { detail: count }));
}

function takeInitial<K extends keyof Calls>(name: K, key: string): Calls[K]["output"] | undefined {
  const pending = initialHydration;
  initialHydration = undefined;
  if (!pending || pending.name !== name || pending.key !== key) return undefined;
  return pending.data as Calls[K]["output"];
}

export function setScopeDigest(digest: string) {
  currentScope = digest;
}

const NAV_READS = new Set(["posts", "readPost", "drive", "directory", "activity", "myPosts"]);
const ATTENTION_WRITES = new Set(["acknowledge", "follow", "trash", "erase", "archive", "leave"]);

export async function call<K extends keyof Calls>(
  name: K,
  input: Calls[K]["input"],
): Promise<Calls[K]["output"]> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const scopeSent = !!currentScope && NAV_READS.has(name);
  if (scopeSent) headers["X-HQ-Scope"] = currentScope;
  let response: Response;
  try {
    response = await fetch(`/api/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
  } catch {
    throw new NetworkError("网络连接中断，请检查网络后重试。");
  }
  if (shouldRetryOverview(name, input, response.status))
    return call(name, { ...input, usage: undefined });
  const scopeHeader = response.headers.get("x-hq-scope");
  const unreadHeader = response.headers.get("x-hq-unread");
  const revHeader = response.headers.get("x-hq-rev");
  const rev = revHeader !== null && /^\d+$/.test(revHeader) ? Number(revHeader) : undefined;
  if (unreadHeader !== null && /^\d+$/.test(unreadHeader)) {
    acceptUnread(Number(unreadHeader), rev);
  }
  if (scopeHeader === "changed" || (scopeSent && response.ok && scopeHeader !== "match")) {
    window.dispatchEvent(new Event("hq-scope-changed"));
  }
  if (response.status === 401) window.dispatchEvent(new Event("hq-session-ended"));
  if (!response.ok) throw await HttpError.from(response);
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("服务暂时不可用，请稍后再试。");
  if (ATTENTION_WRITES.has(name) && unreadHeader === null)
    window.dispatchEvent(new Event("hq-attention"));
  return response.json<Calls[K]["output"]>();
}

// A previous Worker rejects the optional field during a rollback. Retry the original read once.
function shouldRetryOverview(
  name: keyof Calls,
  input: Calls[keyof Calls]["input"],
  status: number,
) {
  return status === 400 && name === "overview" && "usage" in input && input.usage === false;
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
  const [loaded, setData] = useState<
    { key: string; request: Calls[K]["input"]; data: Calls[K]["output"] } | undefined
  >(() => {
    const pre = takeInitial(name, encoded);
    return pre !== undefined
      ? { key: encoded, request: JSON.parse(encoded), data: pre }
      : undefined;
  });
  const hydratedKey = useRef(loaded?.key);
  // Sort and filter changes keep the authorized reading in place. A different
  // destination must never offer actions from the previous folder.
  const data =
    loaded?.key === encoded || name === "readPost" || name === "posts" ? loaded?.data : undefined;
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => {
    hydratedKey.current = undefined;
    setRefresh((v) => v + 1);
  }, []);
  useEffect(() => {
    // Reading and unread counts have their own refresh paths. Disclosure and
    // membership confirmations must retain the decision the Member actually saw.
    if (["readPost", "unread", "copyPlan", "selection"].includes(name)) return;
    window.addEventListener("hq-refresh", reload);
    return () => window.removeEventListener("hq-refresh", reload);
  }, [name, reload]);
  useEffect(() => {
    if (refresh === 0 && hydratedKey.current === encoded) {
      hydratedKey.current = undefined;
      return;
    }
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
