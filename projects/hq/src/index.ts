import type { Env } from "../cloudflare.config.ts";
import { home, invitationState, sendDue } from "./admission.ts";
import { collect } from "./collection.ts";
import { Refusal, transact } from "./database.ts";
import { endpoint } from "./http.ts";
import { sendInvitations } from "./invitations.ts";
import { reconcile } from "./ledger.ts";
import { mark } from "./mark.ts";
import { media } from "./media.ts";
import { retire, snapshot } from "./operations/backup.ts";
import { runOperation } from "./operations/commands.ts";
import { closed } from "./operations/control.ts";
import { expireTrash } from "./trash.ts";

function cookie(request: Request) {
  return request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-hq=([^;]+)/)?.[1] ?? "";
}

export interface Start {
  name: string;
  mark?: string;
  invitation?: { id: string; state: "valid" | "expired" | "revoked" | "exhausted" | "unavailable" };
  home?: Awaited<ReturnType<typeof home>>;
}

async function page(request: Request, env: Env, id?: string) {
  const token = cookie(request);
  const start: Start = id
    ? { name: "HQ" }
    : { name: [env.ORG_SHORT_NAME, "HQ"].filter(Boolean).join(" "), mark };
  if (token) {
    try {
      start.home = await home(env, token, {
        descriptions: new URL(request.url).pathname === "/spaces",
      });
    } catch (error) {
      if (!(error instanceof Refusal && error.status === 401)) throw error;
    }
  }
  if (id) {
    if (start.home) return Response.redirect(`${env.ORIGIN}/`, 303);
    start.invitation = await transact(env, async (tx) => {
      const item = await tx.get("invitation", id);
      return { id, state: item ? invitationState(item, tx.now) : ("unavailable" as const) };
    });
  }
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
        '"><meta name="hq" content="' +
        encodeURIComponent(JSON.stringify(start)) +
        '">',
    );
  const media = new URL(env.MEDIA_ORIGIN).origin;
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
    `img-src 'self' data: blob: ${media}`,
    `connect-src 'self' ${media}`,
    `frame-src ${media}`,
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
    if (
      env.MAINTENANCE !== "open" ||
      (await closed(env).catch(() => {
        console.error("Cannot read the HQ maintenance gate. Check D1 availability.");
        return true;
      }))
    )
      return new Response(request.method === "HEAD" ? null : "服务暂停，请稍后再试。", {
        status: 503,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "private, no-store",
          "Retry-After": "60",
        },
      });
    const { pathname: path, origin } = new URL(request.url);
    if (origin === env.MEDIA_ORIGIN) return media(env, request);
    if (origin !== env.ORIGIN) return new Response(null, { status: 404 });
    if (path.startsWith("/assets/")) {
      const asset = await env.ASSETS.fetch(request.url);
      if (!asset.ok || !/-[\w-]{8,}\.(js|css)$/.test(path)) return asset;
      const response = new Response(asset.body, asset);
      response.headers.set("Cache-Control", "public, max-age=31536000, immutable");
      response.headers.set("X-Content-Type-Options", "nosniff");
      return response;
    }
    const invitation = path.match(/^\/join\/([a-f0-9-]+)$/);
    if (["GET", "HEAD"].includes(request.method)) return page(request, env, invitation?.[1]);
    if (path.startsWith("/upload/"))
      return endpoint(request, env, cookie(request), "upload", path.slice(8));
    if (path.startsWith("/api/")) return endpoint(request, env, cookie(request), path.slice(5));
    return new Response(null, { status: 404 });
  },
};
