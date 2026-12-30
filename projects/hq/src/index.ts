import { z } from "zod";
import type { Env } from "../cloudflare.config.ts";
import { activity } from "./activity.ts";
import { home, invitationState, sendDue } from "./admission.ts";
import { collect } from "./collection.ts";
import { getRevision, parseRow, Refusal, readConsistent } from "./database.ts";
import { directory } from "./directory.ts";
import { drive } from "./drive.ts";
import { endpoint } from "./http.ts";
import { sendInvitations } from "./invitations.ts";
import { reconcile } from "./ledger.ts";
import { media } from "./media.ts";
import { retire, snapshot } from "./operations/backup.ts";
import { runOperation } from "./operations/commands.ts";
import { closed } from "./operations/control.ts";
import { myPosts, posts, readPost } from "./posts.ts";
import { mark } from "./recognition.ts";
import type { Invitation } from "./records.ts";
import { expireTrash } from "./trash.ts";

function cookie(request: Request) {
  return request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-hq=([^;]+)/)?.[1] ?? "";
}

export interface Start {
  name: string;
  mark?: string;
  invitation?: { id: string; state: "valid" | "expired" | "revoked" | "exhausted" | "unavailable" };
  home?: Awaited<ReturnType<typeof home>>;
  initial?: { name: string; key: string; data: unknown };
}

const uuid = z.uuid();

function postInitialRequest(post: string, q: URLSearchParams) {
  const viewParam = q.get("view");
  const view: "discussion" | "gallery" | "table" =
    viewParam === "gallery" || viewParam === "table" ? viewParam : "discussion";
  const orderParam = view === "discussion" ? q.get("order") : q.get(view);
  const allowGrouped = view === "discussion" && orderParam === "grouped";
  const order: "oldest" | "newest" | "grouped" = allowGrouped
    ? "grouped"
    : orderParam === "newest"
      ? "newest"
      : "oldest";
  const target = q.get("target") || undefined;
  if (target && !uuid.safeParse(target).success) return null;
  return {
    name: "readPost" as const,
    input: {
      id: post,
      order,
      target,
      cursor: undefined,
      view,
      filter: view === "table" ? "" : undefined,
    },
  };
}

// Match the client's initial useLoad key to eliminate the cold-load CSR waterfall.
function initialRequest(url: URL) {
  const path = url.pathname;
  const q = url.searchParams;
  if (path === "/members") return { name: "directory" as const, input: {} };
  if (path === "/activity") return { name: "activity" as const, input: {} };
  if (path === "/me/posts") return { name: "myPosts" as const, input: {} };
  const space = path === "/" ? "commons" : path.startsWith("/s/") ? path.slice(3) : undefined;
  if (!space || (space !== "commons" && !uuid.safeParse(space).success)) return null;
  const post = q.get("post");
  if (post && uuid.safeParse(post).success) return postInitialRequest(post, q);
  const tab = q.get("tab");
  if (tab === "drive") {
    const parent = q.get("folder") || undefined;
    const item = q.get("item") || undefined;
    if ((parent && !uuid.safeParse(parent).success) || (item && !uuid.safeParse(item).success))
      return null;
    return { name: "drive" as const, input: { space, parent, item } };
  }
  if (!tab || tab === "posts") {
    const order: "activity" | "created" = q.get("sort") === "created" ? "created" : "activity";
    return { name: "posts" as const, input: { space, order } };
  }
  return null;
}

const INITIAL_LOADERS: Record<string, (env: Env, token: string, input: never) => Promise<unknown>> =
  {
    posts,
    readPost,
    drive,
    directory,
    activity: (env, token) => activity(env, token),
    myPosts: (env, token) => myPosts(env, token),
  };

async function runInitial(env: Env, token: string, url: URL) {
  const plan = initialRequest(url);
  if (!plan) return undefined;
  try {
    const data = await INITIAL_LOADERS[plan.name](env, token, plan.input as never);
    return { name: plan.name, key: JSON.stringify(plan.input), data };
  } catch (error) {
    // Propagate 401/503 fail-closed; signal 403/404 so home() re-verifies Space access.
    if (error instanceof Refusal && (error.status === 403 || error.status === 404))
      return { denied: true as const };
    throw error;
  }
}

async function loadInvitation(
  env: Env,
  id: string,
  method: string,
): Promise<{ invitation?: Start["invitation"]; early?: Response }> {
  try {
    const invitation: NonNullable<Start["invitation"]> = await readConsistent(env, async (r) => {
      const [res] = await r.batch([r.getStmt("invitation", id)]);
      const item = parseRow<Invitation>(res);
      return { id, state: item ? invitationState(item, r.now) : ("unavailable" as const) };
    });
    return { invitation };
  } catch (error) {
    if (error instanceof Refusal && error.status === 503) return { early: unavailable(method) };
    throw error;
  }
}

async function hydrateSession(request: Request, env: Env, start: Start, id?: string) {
  const token = cookie(request);
  if (!token) return undefined;
  const url = new URL(request.url);
  try {
    const [loadedHome, initial] = await Promise.all([
      home(env, token, { descriptions: url.pathname === "/spaces" }),
      !id && request.method === "GET" ? runInitial(env, token, url) : undefined,
    ]);
    const denied = !!initial && "denied" in initial;
    const initialRev = initial && !denied ? getRevision(initial.data) : 0;
    const refreshedHome =
      denied || initialRev > loadedHome.revision
        ? await home(env, token, { descriptions: url.pathname === "/spaces" })
        : loadedHome;
    start.home = refreshedHome;
    // Fail closed on any revision skew: never embed older pre-revocation initial data
    // alongside a newer home snapshot (or vice versa).
    if (initial && !denied && initialRev > 0 && initialRev === refreshedHome.revision) {
      start.initial = initial;
    }
  } catch (error) {
    if (error instanceof Refusal && error.status === 503) return unavailable(request.method);
    if (!(error instanceof Refusal && error.status === 401)) throw error;
  }
  return undefined;
}

async function hydrateStart(
  request: Request,
  env: Env,
  start: Start,
  id?: string,
): Promise<Response | undefined> {
  const sessionEarly = await hydrateSession(request, env, start, id);
  if (sessionEarly) return sessionEarly;
  if (id) {
    if (start.home) return Response.redirect(`${env.ORIGIN}/`, 303);
    const loaded = await loadInvitation(env, id, request.method);
    if (loaded.early) return loaded.early;
    start.invitation = loaded.invitation;
    return undefined;
  }
  if (start.home) return undefined;
  const isClosed = await closed(env).catch(() => {
    console.error("Cannot read the HQ maintenance gate. Check D1 availability.");
    return true;
  });
  return isClosed ? unavailable(request.method) : undefined;
}

async function page(request: Request, env: Env, id?: string) {
  const start: Start = id
    ? { name: "HQ" }
    : { name: [env.ORG_SHORT_NAME, "HQ"].filter(Boolean).join(" "), mark };
  const early = await hydrateStart(request, env, start, id);
  if (early) return early;
  const file = await env.ASSETS.fetch(`${env.ORIGIN}/index.html`);
  if (!file.ok) throw new Error("Missing HQ shell");
  const title = id ? "受邀加入 HQ" : start.name.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const label = title.replaceAll('"', "&quot;");
  const icon = id
    ? "data:,"
    : "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="2" fill="#1947B5"/><path d="' +
          mark +
          '" fill="white"/></svg>',
      );
  const payload = JSON.stringify(start)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  const html = (await file.text())
    .replace('href="data:,"', () => `href="${icon}"`)
    .replace(
      "<title>HQ</title>",
      () =>
        "<title>" +
        title +
        '</title><meta name="apple-mobile-web-app-title" content="' +
        label +
        '"><meta name="application-name" content="' +
        label +
        '"><script id="hq-start" type="application/json">' +
        payload +
        "</script>",
    );
  const mediaOrigin = new URL(env.MEDIA_ORIGIN).origin;
  const policy = [
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self'",
    "font-src 'self'",
    `img-src 'self' data: blob: ${mediaOrigin}`,
    `connect-src 'self' ${mediaOrigin}`,
    `frame-src ${mediaOrigin}`,
  ].join("; ");
  return new Response(request.method === "HEAD" ? null : html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": policy,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function staticAsset(env: Env, request: Request, path: string, isMedia: boolean) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (!path.startsWith("/assets/")) return null;
  return env.ASSETS.fetch(env.ORIGIN + path).then((asset) => {
    const headers = new Headers(asset.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    if (asset.ok && /-[\w-]{8,}\.(?:js|mjs|css)$/.test(path)) {
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
    }
    if (isMedia) {
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    }
    return new Response(request.method === "HEAD" ? null : asset.body, {
      status: asset.status,
      headers,
    });
  });
}

function unavailable(method: string) {
  return new Response(method === "HEAD" ? null : "服务暂停，请稍后再试。", {
    status: 503,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Retry-After": "60",
    },
  });
}

export default {
  async scheduled(event: Pick<ScheduledController, "scheduledTime">, env: Env) {
    if (await runOperation(env)) return;
    if (await closed(env)) return sendDue(env, event.scheduledTime, true);
    if (env.MAINTENANCE !== "open") return;
    await sendDue(env, event.scheduledTime);
    await sendInvitations(env, event.scheduledTime);
    if (Math.floor(event.scheduledTime / 60000) % 15 === 0) {
      try {
        await reconcile(env);
      } catch {
        console.warn("Cannot reconcile the authorization ledger. Check storage and continuity.");
      }
      try {
        await expireTrash(env, event.scheduledTime);
      } catch (error) {
        if (!(error instanceof Refusal && error.status === 503)) throw error;
        console.warn("Trash expiry deferred until durable recording resumes");
      }
      await collect(env, event.scheduledTime);
      try {
        await snapshot(env, event.scheduledTime, true);
        await retire(env);
      } catch {
        console.warn("Snapshot deferred. Check integrity and storage before the next sweep.");
      }
    }
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    if (env.MAINTENANCE !== "open") return unavailable(request.method);
    const { pathname: path, origin } = new URL(request.url);
    const isMedia = origin === env.MEDIA_ORIGIN;
    if (!isMedia && origin !== env.ORIGIN) return new Response(null, { status: 404 });
    // Hashed static bundles contain no private data; serve without hitting D1.
    const asset = staticAsset(env, request, path, isMedia);
    if (asset) return asset;
    if (isMedia) return media(env, request);
    const invitation = path.match(/^\/join\/([a-f0-9-]+)$/);
    if (["GET", "HEAD"].includes(request.method)) return page(request, env, invitation?.[1]);
    if (path.startsWith("/upload/"))
      return endpoint(request, env, cookie(request), "upload", path.slice(8));
    if (path.startsWith("/api/")) return endpoint(request, env, cookie(request), path.slice(5));
    return new Response(null, { status: 404 });
  },
};
