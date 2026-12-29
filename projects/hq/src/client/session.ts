import { useEffect } from "react";
import type { Start } from "../index.ts";
import { call } from "./api.ts";

type Home = NonNullable<Start["home"]>;

const revoked = new Set<string>();

export function cleanDrafts(home?: Home) {
  for (const key of Object.keys(localStorage)) {
    const [type, member, space, since] = key.split(":");
    if (
      type === "draft" &&
      (member !== home?.me.id ||
        !home?.spaces.some((s) => s.id === space && String(s.accessSince) === since))
    )
      localStorage.removeItem(key);
  }
  if (!home) sessionStorage.clear();
}

const removedPosts = new Set<string>();
export function forgetPost(id: string) {
  removedPosts.add(id);
  for (const key of Object.keys(localStorage)) {
    const [kind, , , , post] = key.split(":");
    if (kind === "draft" && post === id) localStorage.removeItem(key);
  }
}
export function canSave(space: string, post?: string) {
  return !revoked.has(space) && (!post || !removedPosts.has(post));
}

function markLost(previous: Home, current: Home) {
  const changed = current.me.id !== previous.me.id;
  for (const old of previous.spaces) {
    if (
      changed ||
      !current.spaces.some((s) => s.id === old.id && s.accessSince === old.accessSince)
    )
      revoked.add(old.id);
  }
}

export function useSession(
  initial: Home,
  spaces: (s: Home["spaces"]) => void,
  identity: (m: Home["me"]) => void,
) {
  useEffect(() => {
    let live = true;
    let busy = false;
    let previous = initial;
    let outdated = false;
    const changed = () => {
      outdated = true;
    };
    async function refresh() {
      if (busy || document.hidden) return;
      busy = true;
      outdated = false;
      try {
        const current = await call("home", {});
        if (!live) return;
        markLost(previous, current);
        if (revoked.size) {
          document.documentElement.hidden = true;
          cleanDrafts(current);
          location.reload();
          return;
        }
        // A committed local change can race an older reconnect response.
        if (outdated) return;
        window.dispatchEvent(new Event("hq-refresh"));
        previous = current;
        spaces(current.spaces);
        identity(current.me);
      } catch {
        // A connection failure says nothing about membership. Recheck on reconnect.
      } finally {
        busy = false;
        if (live && outdated) void refresh();
      }
    }
    function signedOut() {
      for (const space of previous.spaces) revoked.add(space.id);
      document.documentElement.hidden = true;
      cleanDrafts();
      location.replace("/");
    }
    window.addEventListener("hq-session-ended", signedOut);
    const timer = window.setInterval(refresh, 20000);
    window.addEventListener("hq-space-change", changed);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      window.removeEventListener("hq-session-ended", signedOut);
      window.clearInterval(timer);
      window.removeEventListener("hq-space-change", changed);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [initial, spaces, identity]);
}
