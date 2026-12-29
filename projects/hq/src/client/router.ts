import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { saveScroll } from "./session.ts";

export interface ReturnContext {
  href: string;
  label: string;
  steps?: number;
}

export type TransitionKind = "drill-in" | "drill-out" | "lateral" | "none";

export interface LocationSnapshot {
  pathname: string;
  search: string;
  href: string;
  returnContext?: ReturnContext;
}

const listeners = new Set<() => void>();
let current = readLocation();
let activeTransition: ViewTransition | undefined;
let navVersion = 0;

function readLocation(): LocationSnapshot {
  const state = history.state as { returnContext?: ReturnContext } | null;
  return {
    pathname: location.pathname,
    search: location.search,
    href: location.pathname + location.search,
    returnContext: state?.returnContext,
  };
}

function emit() {
  const next = readLocation();
  if (
    next.pathname === current.pathname &&
    next.search === current.search &&
    next.returnContext?.href === current.returnContext?.href &&
    next.returnContext?.steps === current.returnContext?.steps
  )
    return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function syncLocation() {
  current = readLocation();
}

export function subscribeLocation(listener: () => void) {
  return subscribe(listener);
}

export function useLocation(): LocationSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}

export function isAppPath(url: URL) {
  if (url.origin !== location.origin) return false;
  const p = url.pathname;
  if (
    p === "/" ||
    p === "/spaces" ||
    p === "/activity" ||
    p === "/members" ||
    p === "/me" ||
    p === "/me/posts" ||
    p === "/admin"
  )
    return true;
  return p.startsWith("/s/") && p.length > 3;
}

function depth(url: URL) {
  const p = url.pathname;
  const q = url.searchParams;
  if (p === "/me/posts" || p === "/admin") return 2;
  if (q.get("post")) return 2;
  if (q.get("tab") === "drive") return q.get("folder") || q.get("item") ? 3 : 2;
  if (q.get("tab") === "manage" && q.has("trash")) return 3;
  return 1;
}

export function classifyTransition(from: URL, to: URL): TransitionKind {
  if (from.pathname === to.pathname && from.search === to.search) return "none";
  // Cross-context jump from Post into Drive reads as drilling deeper into the referenced artifact.
  if (from.searchParams.get("post") && to.searchParams.get("tab") === "drive") return "drill-in";
  const dFrom = depth(from);
  const dTo = depth(to);
  if (dTo > dFrom) return "drill-in";
  if (dTo < dFrom) return "drill-out";
  return "lateral";
}

function runWithTransition(kind: TransitionKind, version: number, commit: () => void) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const start = document.startViewTransition?.bind(document);
  if (kind === "none" || reduced || !start) {
    if (version === navVersion) commit();
    return;
  }
  activeTransition?.skipTransition();
  document.documentElement.dataset.transition = kind;
  const transition = start(() => {
    if (version === navVersion) flushSync(commit);
  });
  activeTransition = transition;
  void transition.ready.catch(() => {});
  void transition.updateCallbackDone.catch(() => {});
  void transition.finished
    .catch(() => {})
    .finally(() => {
      if (activeTransition === transition) {
        activeTransition = undefined;
        delete document.documentElement.dataset.transition;
      }
    });
}

function closeOpenPopovers() {
  for (const el of document.querySelectorAll<HTMLElement>("[popover]:popover-open")) {
    if (typeof el.hidePopover === "function" && el.matches(":popover-open")) el.hidePopover();
  }
}

export function navigate(
  to: string,
  options: {
    replace?: boolean;
    transition?: TransitionKind;
    returnContext?: ReturnContext;
    preserveScroll?: boolean;
    link?: HTMLAnchorElement;
  } = {},
) {
  const from = new URL(location.href);
  const target = new URL(to, location.href);
  if (!isAppPath(target)) {
    if (options.replace) location.replace(target.href);
    else location.assign(target.href);
    return;
  }
  if (from.pathname === target.pathname && from.search === target.search) {
    closeOpenPopovers();
    return;
  }
  closeOpenPopovers();
  if (!options.replace && !options.preserveScroll) saveScroll(options.link);
  const nextState: Record<string, unknown> =
    options.replace && history.state && typeof history.state === "object"
      ? { ...(history.state as Record<string, unknown>) }
      : {};
  if (options.returnContext) nextState.returnContext = options.returnContext;
  const kind = options.transition ?? classifyTransition(from, target);
  const version = ++navVersion;
  if (options.replace) history.replaceState(nextState, "", target.pathname + target.search);
  else history.pushState(nextState, "", target.pathname + target.search);
  if (!options.replace || target.pathname === "/spaces")
    window.dispatchEvent(new Event("hq-navigate"));
  runWithTransition(kind, version, () => {
    if (!options.preserveScroll) window.scrollTo({ top: 0, behavior: "instant" });
    emit();
  });
}

let installed = false;
export function installRouter() {
  if (installed) return;
  installed = true;
  window.addEventListener("popstate", () => {
    navVersion++;
    closeOpenPopovers();
    activeTransition?.skipTransition();
    window.dispatchEvent(new Event("hq-navigate"));
    emit();
  });
  document.addEventListener("click", (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link =
      event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || link.target || link.hasAttribute("download")) return;
    const target = new URL(link.href, location.href);
    if (!isAppPath(target)) return;
    // Let unauthenticated screens perform standard navigation when reloading or exiting.
    if (!document.querySelector(".shell")) return;
    event.preventDefault();
    const from = new URL(location.href);
    let returnContext: ReturnContext | undefined;
    if (from.searchParams.get("post") && target.searchParams.get("tab") === "drive") {
      returnContext = {
        href: from.pathname + from.search,
        label: "返回原帖",
        steps: 1,
      };
    } else if (
      from.searchParams.get("tab") === "drive" &&
      target.searchParams.get("tab") === "drive" &&
      current.returnContext
    ) {
      // Preserve the post return depth while browsing subfolders inside Drive.
      returnContext = {
        href: current.returnContext.href,
        label: current.returnContext.label,
        steps: current.returnContext.steps ? current.returnContext.steps + 1 : undefined,
      };
    }
    navigate(target.pathname + target.search, {
      returnContext,
      link: event.detail === 0 ? link : undefined,
    });
  });
}
