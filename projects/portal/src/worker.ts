import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { library } from "./assets.ts";
import { attachments } from "./attachments.ts";
import { auth, identify, protectedAuth } from "./auth.ts";
import { projects } from "./boards.ts";
import { collaboration } from "./collaboration.ts";
import { deny, messages, type Portal } from "./core.ts";
import { webhook } from "./events.ts";
import { identity, oauth } from "./github.ts";
import { people } from "./governance.ts";
import { scheduled } from "./reconcile.ts";
import { queue } from "./refresh.ts";

const app = new Hono<Portal>();
app.onError((err, c) => {
  const status = err instanceof HTTPException ? err.status : err instanceof ZodError ? 400 : 500;
  if (status === 500) console.error({ event: "request_failed", error: err.name });
  return c.json({ error: status }, status);
});
app.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("X-Content-Type-Options", "nosniff");
  if (c.req.path === "/webhook" && c.req.method === "POST") return webhook(c);
  if (c.req.method !== "GET" && c.req.header("origin") !== c.env.ORIGIN) deny();
  if (c.req.method === "POST" && c.req.raw.body) {
    if (!c.req.header("content-type")?.startsWith("application/json")) deny(400);
    try {
      await c.req.json();
    } catch {
      deny(400);
    }
  }
  await next();
});
app.get("/locale", (c) => c.json({ ui: messages(c.env).ui, lang: messages(c.env).lang }));
app.route("/", auth);
app.route("/", oauth);
app.use("*", async (c, next) => {
  await identify(c);
  await next();
});
app.get("/taxonomy", (c) => c.json(messages(c.env).taxonomy ?? {}));
app.route("/", protectedAuth);

app.route("/", people);
app.route("/", identity);
app.route("/", collaboration);
app.route("/", projects);
app.route("/", library);
app.route("/", attachments);
export default { fetch: app.fetch, queue, scheduled };
