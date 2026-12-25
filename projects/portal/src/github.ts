import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { identify, session } from "./auth.ts";
import { type Bindings, deny, hash, id, now, type Portal, sql } from "./core.ts";

const encoder = new TextEncoder();
const bytes = (str: string) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
const base = (buf: Uint8Array) => btoa(String.fromCharCode(...buf));
const baseurl = (buf: Uint8Array) =>
  base(buf).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

const installationShape = z.object({ token: z.string().min(1), expires_at: z.string().optional() });
const cachedInstallation = z.object({ token: z.string().min(1), expires: z.int() });
const appMetaShape = z.object({ slug: z.string().min(1) });
const cachedAppBot = z.object({ client: z.string().min(1), login: z.string().min(1) });
const oauthTokenShape = z.object({ access_token: z.string().min(1) });
const githubUserShape = z.object({
  node_id: z.string().min(1),
  login: z.string().min(1),
  avatar_url: z.string().default(""),
});

async function cipher(
  e: Pick<Bindings, "KEY">,
  context: string,
  payload: z.infer<typeof cachedInstallation> | string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest("SHA-256", encoder.encode(e.KEY)),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const data = typeof payload === "string" ? bytes(payload) : null;
  const iv = data ? data.slice(0, 12) : crypto.getRandomValues(new Uint8Array(12));
  const params = { name: "AES-GCM", iv, additionalData: encoder.encode(context) };
  if (data) {
    return new TextDecoder().decode(await crypto.subtle.decrypt(params, key, data.slice(12)));
  }
  const sealed = await crypto.subtle.encrypt(params, key, encoder.encode(JSON.stringify(payload)));
  return base(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

async function exchangeOAuthCode(e: Bindings, code: string) {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: e.CLIENT,
      client_secret: e.CLIENT_SECRET,
      code,
      redirect_uri: `${e.ORIGIN}/callback`,
    }),
  });
  if (!response.ok) deny(502);
  const result = oauthTokenShape.safeParse(await response.json());
  if (!result.success) deny(502);
  return result.data.access_token;
}

export function github(path: string, token: string, init: RequestInit = {}) {
  return fetch(`https://api.github.com${path}`, {
    ...init,
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": "Portal",
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
}

const nonce = "__Host-oauth";
export const oauth = new Hono<Portal>();

oauth.post("/github", async (c) => {
  if (getCookie(c, "__Host-portal")) await identify(c);
  const state = id();
  const secret = id();
  await sql(
    c,
    "INSERT INTO oauth(state,nonce,session,expires) VALUES(?,?,?,?)",
    state,
    await hash(c.env, secret),
    c.var.session ?? null,
    now() + 600,
  ).run();
  setCookie(c, nonce, secret, {
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 600,
  });
  return c.json({
    url: `https://github.com/login/oauth/authorize?${new URLSearchParams({
      client_id: c.env.CLIENT,
      state,
      redirect_uri: `${c.env.ORIGIN}/callback`,
    })}`,
  });
});

oauth.get("/callback", async (c) => {
  const row = await sql(
    c,
    "DELETE FROM oauth WHERE state=? AND nonce=? AND expires>? RETURNING session",
    c.req.query("state") ?? "",
    await hash(c.env, getCookie(c, nonce) ?? ""),
    now(),
  ).first<{ session: string | null }>();
  if (!row) deny();
  if (row.session) {
    await identify(c);
    if (c.var.session !== row.session) deny();
  }
  const accessToken = await exchangeOAuthCode(c.env, c.req.query("code") ?? "");
  const user = await github("/user", accessToken);
  if (!user.ok) deny();
  const parsed = githubUserShape.safeParse(await user.json());
  if (!parsed.success) deny(502);
  const profile = parsed.data;
  const bound = await sql(
    c,
    "SELECT member,status FROM identities JOIN members ON id=member WHERE github=?",
    profile.node_id,
  ).first<{ member: string; status: string }>();
  const member = row.session ? c.var.member.id : bound?.member;
  if (!member || (bound && (bound.status !== "active" || bound.member !== member))) deny();
  const result = await sql(
    c,
    `INSERT INTO identities(member,github,login,avatar) VALUES(?,?,?,?)
     ON CONFLICT(member) DO UPDATE SET login=excluded.login,avatar=excluded.avatar
     WHERE identities.github=excluded.github`,
    member,
    profile.node_id,
    profile.login,
    profile.avatar_url,
  ).run();
  if (!result.meta.changes) deny(409);
  if (!row.session) await session(c, member);
  return c.redirect("/");
});

export const identity = new Hono<Portal>();
identity.get("/identity", async (c) =>
  c.json(
    (await sql(c, "SELECT login,avatar FROM identities WHERE member=?", c.var.member.id).first()) ??
      {},
  ),
);

type App = Pick<Bindings, "CLIENT" | "APP_KEY" | "INSTALLATION">;

async function signAppJwt(e: Pick<Bindings, "CLIENT" | "APP_KEY">) {
  const encode = (value: unknown) => baseurl(encoder.encode(JSON.stringify(value)));
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: now() - 60, exp: now() + 540, iss: e.CLIENT })}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    bytes(e.APP_KEY.replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g, "")),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  return `${unsigned}.${baseurl(new Uint8Array(signature))}`;
}

async function mint(e: App) {
  const response = await github(
    `/app/installations/${e.INSTALLATION}/access_tokens`,
    await signAppJwt(e),
    { method: "POST" },
  );
  if (!response.ok) deny(502);
  const result = installationShape.safeParse(await response.json());
  if (!result.success) deny(502);
  const { token, expires_at } = result.data;
  const issued = now();
  const limit = issued + 3600;
  const expiry = expires_at === undefined ? limit : Math.floor(Date.parse(expires_at) / 1000);
  if (!Number.isFinite(expiry) || expiry <= issued) deny(502);
  return { token, expires: Math.min(limit, expiry) - 300 };
}

export async function appBotLogin(e: Pick<Bindings, "CLIENT" | "APP_KEY"> & { DB?: D1Database }) {
  if (e.DB) {
    const cached = await e.DB.prepare("SELECT value FROM cache WHERE key='app_bot' AND expires>?")
      .bind(now())
      .first<string>("value");
    if (cached) {
      try {
        const entry = cachedAppBot.parse(JSON.parse(cached));
        if (entry.client === e.CLIENT) return entry.login;
      } catch {
        // Damaged cache entry must not prevent a fresh lookup.
      }
    }
  }
  const response = await github("/app", await signAppJwt(e));
  if (!response.ok) deny(502);
  const result = appMetaShape.safeParse(await response.json());
  if (!result.success) deny(502);
  const login = `${result.data.slug}[bot]`;
  if (e.DB) {
    await e.DB.prepare("INSERT OR REPLACE INTO cache VALUES('app_bot',?,?)")
      .bind(now() + 86400, JSON.stringify({ client: e.CLIENT, login }))
      .run();
  }
  return login;
}

export async function installation(e: App & Pick<Bindings, "KEY"> & { DB?: D1Database }) {
  if (!e.DB) return (await mint(e)).token;
  const context = `installation:${e.CLIENT}:${e.INSTALLATION}`;
  const cached = await e.DB.prepare(
    "SELECT value FROM cache WHERE key='installation' AND expires>?",
  )
    .bind(now())
    .first<string>("value");
  if (cached) {
    try {
      const entry = cachedInstallation.parse(JSON.parse(await cipher(e, context, cached)));
      if (entry.expires > now()) return entry.token;
    } catch {
      // A rotated key or damaged cache entry must not prevent a fresh mint.
    }
  }
  const entry = await mint(e);
  if (entry.expires > now()) {
    await e.DB.prepare("INSERT OR REPLACE INTO cache VALUES('installation',?,?)")
      .bind(entry.expires, await cipher(e, context, entry))
      .run();
  }
  return entry.token;
}

export class MutationRejected extends HTTPException {
  constructor() {
    super(502);
  }
}

type GraphError = { type?: string; path?: string[]; extensions?: { code?: string } };

function rejected(error: GraphError, noData: boolean) {
  const type = error.type ?? error.extensions?.code;
  if (error.path?.length) {
    return (
      error.path.length === 1 && ["FORBIDDEN", "UNPROCESSABLE", "NOT_FOUND"].includes(type ?? "")
    );
  }
  return (
    noData &&
    (!type ||
      [
        "GRAPHQL_VALIDATION_FAILED",
        "GRAPHQL_PARSE_FAILED",
        "VALIDATION",
        "VALIDATION_FAILED",
        "BAD_USER_INPUT",
        "RATE_LIMITED",
        "MAX_NODE_LIMIT_EXCEEDED",
      ].includes(type))
  );
}

export async function graph<T>(token: string, query: string, variables: Record<string, unknown>) {
  const response = await github("/graphql", token, {
    method: "POST",
    body: JSON.stringify({ query, variables }),
  });
  if (query.startsWith("mutation") && [400, 401, 403, 404, 422, 429].includes(response.status)) {
    throw new MutationRejected();
  }
  if (!response.ok) deny(502);
  const result = await response.json<{ data: T; errors?: GraphError[] }>();
  if (
    query.startsWith("mutation") &&
    result.errors?.length &&
    result.errors.every((err) => rejected(err, !("data" in result) || result.data === null)) &&
    !Object.values(result.data ?? {}).some(Boolean)
  ) {
    throw new MutationRejected();
  }
  if (result.errors?.length || !result.data) deny(502);
  return result.data;
}

export async function mutate<T>(
  token: string,
  name: string,
  input: object,
  selection = "clientMutationId",
) {
  const type = `${name[0].toUpperCase() + name.slice(1)}Input`;
  const result = await graph<Record<string, T>>(
    token,
    `mutation($input:${type}!){${name}(input:$input){${selection}}}`,
    { input },
  );
  if (!result[name]) deny(502);
  return result[name];
}
