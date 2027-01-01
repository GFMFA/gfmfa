import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { Start } from "../index.ts";
import { scopeDigest } from "../recognition.ts";
import { acceptUnread, call, clearInitial, setScopeDigest } from "./api.ts";

type Home = NonNullable<Start["home"]>;

const revoked = new Set<string>();

function accessBySpace(home: Home) {
  const access = new Map<string, number>();
  for (const space of home.spaces) access.set(space.id, space.accessSince);
  return access;
}

export function deviceStorage<T>(access: () => T) {
  try {
    return access();
  } catch (error) {
    if (
      !(
        error instanceof DOMException &&
        ["SecurityError", "QuotaExceededError"].includes(error.name)
      )
    )
      throw error;
    console.warn("Browser storage unavailable.");
  }
}

export function cleanDrafts(home?: Home) {
  let access: Map<string, number> | undefined;
  function removeStale(storage: Storage, kind: string) {
    for (const key of Object.keys(storage)) {
      const [type, member, space, since] = key.split(":");
      if (type !== kind) continue;
      if (home && member === home.me.id) {
        access ??= accessBySpace(home);
        const start = access.get(space);
        if (start !== undefined && String(start) === since) continue;
      }
      storage.removeItem(key);
    }
  }
  deviceStorage(() => removeStale(localStorage, "draft"));
  deviceStorage(() => (home ? removeStale(sessionStorage, "filter") : sessionStorage.clear()));
}

const removedPosts = new Set<string>();
export function forgetPost(id: string) {
  removedPosts.add(id);
  deviceStorage(() => {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith("filter:") && key.split(":")[4] === id) sessionStorage.removeItem(key);
    }
  });
  deviceStorage(() => {
    for (const key of Object.keys(localStorage)) {
      const [kind, , , , post] = key.split(":");
      if (kind === "draft" && post === id) localStorage.removeItem(key);
    }
  });
}
export function canSave(space: string, post?: string) {
  return !revoked.has(space) && (!post || !removedPosts.has(post));
}

function markLost(previous: Home, current: Home) {
  const access = previous.me.id === current.me.id ? accessBySpace(current) : undefined;
  for (const old of previous.spaces) {
    if (access?.get(old.id) !== old.accessSince) revoked.add(old.id);
  }
}

export function refreshHome() {
  return call("home", { descriptions: location.pathname === "/spaces" });
}

function handleRevocation(previous: Home, current: Home) {
  markLost(previous, current);
  if (!revoked.size) return false;
  document.documentElement.hidden = true;
  try {
    cleanDrafts(current);
  } finally {
    location.reload();
  }
  return true;
}

function fetchHomeSafely() {
  return refreshHome().catch(() => {
    console.warn(
      "Unable to refresh HQ access. Will retry on reconnect or the next foreground check.",
    );
    return undefined;
  });
}

function nextMode(
  pending: "background" | "navigate" | undefined,
  outdated: boolean,
): "background" | "navigate" | undefined {
  return pending ?? (outdated ? "background" : undefined);
}

// Routes whose own mount query carries X-HQ-Scope for live revocation & unread verification.
function selfVerifyingRoute(pathname: string, search: string, spaces: Home["spaces"]) {
  if (pathname === "/members" || pathname === "/activity" || pathname === "/me/posts") return true;
  const q = new URLSearchParams(search);
  const spaceId =
    pathname === "/" ? "commons" : pathname.startsWith("/s/") ? pathname.slice(3) : "";
  if (!spaceId || !spaces.some((s) => s.id === spaceId)) return false;
  if (q.has("post")) return true;
  const tab = q.get("tab");
  return tab === null || tab === "posts" || tab === "drive";
}

export function useSession(
  initial: Home,
  spaces: (s: Home["spaces"]) => void,
  identity: (m: Home["me"]) => void,
) {
  const trigger = useRef<() => Promise<Home | undefined>>(async () => undefined);
  useEffect(() => {
    let live = true;
    let inflight: Promise<Home | undefined> | undefined;
    let previous = initial;
    let outdated = false;
    let pending: "background" | "navigate" | undefined;
    setScopeDigest(scopeDigest(initial.me, initial.spaces));
    const changed = () => {
      outdated = true;
    };
    async function apply(mode: "background" | "navigate" | "force") {
      const current = await fetchHomeSafely();
      if (!live || !current || handleRevocation(previous, current)) return undefined;
      // A committed local change can race an older reconnect response.
      if (outdated && mode !== "force") return undefined;
      setScopeDigest(scopeDigest(current.me, current.spaces));
      acceptUnread(current.unread, current.revision);
      if (mode === "background") window.dispatchEvent(new Event("hq-refresh"));
      previous = current;
      spaces(current.spaces);
      identity(current.me);
      return current;
    }
    async function refresh(
      mode: "background" | "navigate" | "force" = "background",
    ): Promise<Home | undefined> {
      if (mode === "background" && document.hidden) return undefined;
      if (inflight) {
        pending = mode === "background" ? "background" : (pending ?? "navigate");
        await inflight;
        return live && mode === "force" ? refresh("force") : undefined;
      }
      outdated = false;
      pending = undefined;
      inflight = apply(mode);
      try {
        return await inflight;
      } finally {
        inflight = undefined;
        const followUp = nextMode(pending, outdated);
        pending = undefined;
        if (live && followUp) void refresh(followUp);
      }
    }
    trigger.current = () => refresh("force");
    const onBackground = () => void refresh("background");
    const onNavigate = () => {
      clearInitial();
      if (selfVerifyingRoute(location.pathname, location.search, previous.spaces)) return;
      void refresh("navigate");
    };
    const onScopeChanged = () => void refresh("navigate");
    function signedOut() {
      for (const space of previous.spaces) revoked.add(space.id);
      document.documentElement.hidden = true;
      try {
        cleanDrafts();
      } finally {
        location.replace("/");
      }
    }
    window.addEventListener("hq-session-ended", signedOut);
    const timer = window.setInterval(onBackground, 20000);
    window.addEventListener("hq-space-change", changed);
    window.addEventListener("hq-navigate", onNavigate);
    window.addEventListener("hq-scope-changed", onScopeChanged);
    window.addEventListener("focus", onBackground);
    window.addEventListener("online", onBackground);
    document.addEventListener("visibilitychange", onBackground);
    return () => {
      live = false;
      trigger.current = async () => undefined;
      window.removeEventListener("hq-session-ended", signedOut);
      window.clearInterval(timer);
      window.removeEventListener("hq-space-change", changed);
      window.removeEventListener("hq-navigate", onNavigate);
      window.removeEventListener("hq-scope-changed", onScopeChanged);
      window.removeEventListener("focus", onBackground);
      window.removeEventListener("online", onBackground);
      document.removeEventListener("visibilitychange", onBackground);
    };
  }, [initial, spaces, identity]);
  return useCallback(() => trigger.current(), []);
}

export function saveScroll(link?: HTMLAnchorElement) {
  const readingLink = link && {
    href: link.href,
    top: link.getBoundingClientRect().top,
    entry: link.closest('[id^="entry-"]')?.id,
  };
  history.replaceState({ ...history.state, readingY: scrollY, readingLink }, "");
}

// The browser may attempt restoration before a lazy page has any rows.
export function restoreScroll() {
  const y = history.state?.readingY;
  if (!Number.isFinite(y)) return false;
  window.scrollTo({ top: y, behavior: "instant" });
  const { readingY: _y, readingLink, ...state } = history.state;
  if (readingLink) {
    // The same File can appear in more than one reply. Never focus a different
    // destination when an entry disappears or its position in the list changes.
    let target: HTMLElement | undefined;
    let distance = Infinity;
    const links = readingLink.entry
      ? (document
          .getElementById(readingLink.entry)
          ?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])
      : document.links;
    for (const link of links) {
      if (link.href !== readingLink.href) continue;
      const { top, bottom } = link.getBoundingClientRect();
      if (bottom <= top || (!readingLink.entry && (bottom <= 0 || top >= innerHeight))) continue;
      const delta = Math.abs(top - readingLink.top);
      if (delta < distance) {
        distance = delta;
        target = link;
      }
    }
    if (target && readingLink.entry)
      window.scrollBy({
        top: target.getBoundingClientRect().top - readingLink.top,
        behavior: "instant",
      });
    target?.focus({ preventScroll: true });
  }
  history.replaceState(state, "");
  return true;
}

export function useReturnScroll(ready: boolean) {
  useLayoutEffect(() => {
    if (ready) restoreScroll();
  }, [ready]);
}
