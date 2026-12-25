import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { english } from "./copy.ts";

export type Member = {
  id: string;
  name: string;
  real: string;
  email: string;
  role: "admin" | "member";
  summary: string;
  phone: string;
  contact: string;
  notify: number;
  avatar: string | null;
  sync_avatar: number;
};

export type Bindings = {
  DB: D1Database;
  KEY: string;
  WEBHOOK: string;
  EVENTS: { send(job: import("./events.ts").Job): Promise<void> };
  DRIVE_CLIENT: string;
  DRIVE_SECRET: string;
  DRIVE_REFRESH: string;
  DRIVE_ROOT: string;
  MAX_BYTES: string;
  APP_KEY: string;
  INSTALLATION: string;
  REPO: string;
  CLIENT: string;
  CLIENT_SECRET: string;
  OWNER: string;
  ORIGIN: string;
  FROM: string;
  SENDER: string;
  EMAIL: {
    send(m: {
      to: string;
      from: { email: string; name: string };
      subject: string;
      text: string;
    }): Promise<unknown>;
  };
  LOCALE?: string;
};

export type Portal = { Bindings: Bindings; Variables: { member: Member; session: string } };
export type C = Context<Portal>;
export const id = () => crypto.randomUUID();
export const now = () => Math.floor(Date.now() / 1000);
export const title = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((v) => !v.includes("\0"));
export const email = z.email().toLowerCase();

export function deny(status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502 = 403): never {
  throw new HTTPException(status);
}

export function sql(c: C, query: string, ...params: unknown[]) {
  return c.env.DB.prepare(query).bind(...params);
}

export async function hash(env: Bindings, value: string) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    bytes.encode(env.KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.encode(value))),
    ),
  );
}

export function send(e: Bindings, to: string, subject: string, text: string) {
  return e.EMAIL.send({ from: { email: e.FROM, name: e.SENDER }, to, subject, text });
}

export const catalog = z
  .object({
    signIn: z.string(),
    invite: z.string(),
    code: z.string(),
    lang: z.string(),
    ui: z.partialRecord(z.enum(english), z.string()),
    taxonomy: z.record(z.string(), z.string()),
  })
  .partial();

export function messages(e: Bindings) {
  const parsed = catalog.safeParse(JSON.parse(e.LOCALE || "{}"));
  if (!parsed.success) throw Error("Invalid locale");
  return {
    signIn: "Sign in",
    invite: "Join Portal",
    code: "Verification code",
    ...parsed.data,
  };
}

export function streamMediaResponse(r: Response, mime: string, name: string, download: boolean) {
  const safe =
    /^(image\/(jpeg|png|webp|gif|avif)|video\/(mp4|webm|ogg)|audio\/(mpeg|ogg|mp4|wav|webm)|application\/pdf)$/.test(
      mime,
    );
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": safe ? mime : "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Content-Disposition": `${safe && !download ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name).replaceAll("'", "%27")}`,
    "Accept-Ranges": "bytes",
  });
  for (const key of ["Content-Range", "Content-Length", "ETag"]) {
    const value = r.headers.get(key);
    if (value) headers.set(key, value);
  }
  return new Response(r.body, { status: r.status, headers });
}
