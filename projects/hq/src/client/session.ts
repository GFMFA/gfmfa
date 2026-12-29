import { useEffect, useLayoutEffect } from "react";
import type { Start } from "../index.ts";
import { call } from "./api.ts";

type Home = NonNullable<Start["home"]>;

const revoked = new Set<string>();

function removeStale(storage: Storage, kind: string, home?: Home) {
  for (const key of Object.keys(storage)) {
    const [type, member, space, since] = key.split(":");
    if (
      type === kind &&
      (member !== home?.me.id ||
        !home?.spaces.some((s) => s.id === space && String(s.accessSince) === since))
    )
      storage.removeItem(key);
  }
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
  deviceStorage(() => removeStale(localStorage, "draft", home));
  deviceStorage(() =>
    home ? removeStale(sessionStorage, "filter", home) : sessionStorage.clear(),
  );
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
  const changed = current.me.id !== previous.me.id;
  for (const old of previous.spaces) {
    if (
      changed ||
      !current.spaces.some((s) => s.id === old.id && s.accessSince === old.accessSince)
    )
      revoked.add(old.id);
  }
}

export function refreshHome() {
  return call("home", { descriptions: location.pathname === "/spaces" });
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
        const current = await refreshHome().catch(() => {
          console.warn(
            "Unable to refresh HQ access. Will retry on reconnect or the next foreground check.",
          );
        });
        if (!live || !current) return;
        markLost(previous, current);
        if (revoked.size) {
          document.documentElement.hidden = true;
          try {
            cleanDrafts(current);
          } finally {
            location.reload();
          }
          return;
        }
        // A committed local change can race an older reconnect response.
        if (outdated) return;
        window.dispatchEvent(new Event("hq-refresh"));
        previous = current;
        spaces(current.spaces);
        identity(current.me);
      } finally {
        busy = false;
        if (live && outdated) void refresh();
      }
    }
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
