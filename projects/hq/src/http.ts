import { z } from "zod";
import type { Env } from "../cloudflare.config.ts";
import { acknowledge, activity, unread, unreadWithRevision } from "./activity.ts";
import { home, join, requestCode, verifyCode } from "./admission.ts";
import { copy, copyPlan } from "./copy.ts";
import {
  getReadToken,
  getRevision,
  Refusal,
  readTokensCompatible,
  requireThat,
} from "./database.ts";
import { directory, editProfile, roster } from "./directory.ts";
import { draftLabels } from "./draft-labels.ts";
import { drive, folder, links, organize } from "./drive.ts";
import { changeEmail, finishRecovery, startChange, startRecovery } from "./email.ts";
import { invitations, invite, revoke } from "./invitations.ts";
import { mediaCode } from "./media.ts";
import {
  correctName,
  deactivate,
  forceSignOut,
  reactivate,
  setOrgAdmin,
  signOut,
} from "./members.ts";
import {
  changes,
  citations,
  history,
  lock,
  myPosts,
  pin as pinPost,
  posts,
  publish,
  react,
  readPost,
  revise,
} from "./posts.ts";
import { canRevalidateList, listDigest, mark, scopeDigest } from "./recognition.ts";
import {
  archive,
  createSpace,
  dispose,
  editSpace,
  follow,
  leave,
  makePrivate,
  manager,
  membership,
  orphans,
  overview,
  selection,
} from "./spaces.ts";
import { begin, chunk, closeBatch, pending, resume } from "./transfer.ts";
import { bin, erase, eraseItem, restore, trash, trashItem } from "./trash.ts";

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const challenge = z.strictObject({ email, invitation: z.uuid().optional() });

function action<I extends z.ZodType, R>(
  schema: I,
  run: (env: Env, token: string, input: z.output<I>) => Promise<R>,
) {
  return { schema, run };
}

function verified(env: Env, result: { proof?: string; session?: string }) {
  if (result.session) return { credential: result.session };
  return { proof: result.proof, mark, name: [env.ORG_SHORT_NAME, "HQ"].filter(Boolean).join(" ") };
}

const byId = z.strictObject({ id: z.uuid() });
const pin = z.string().regex(/^\d{6}$/);
const itemName = z.string().trim().min(1).max(240);
const reason = z.string().trim().max(160).optional();
const version = z.int().positive();
const spaceName = z.string().trim().min(1).max(56);
const description = z.string().max(280).optional();
const spaceId = z.union([z.uuid(), z.literal("commons")]);
const space = z.strictObject({ id: spaceId });
const empty = z.strictObject({});
const document = z.strictObject({
  title: z.string().trim().max(200).optional(),
  blocks: z.array(z.unknown()),
});
const target = byId.extend({ kind: z.enum(["post", "entry"]) });
const group = z.array(z.uuid());
const destination = z.strictObject({ space: spaceId, parent: z.uuid().optional() });
const upload = destination.extend({
  name: itemName,
  bytes: z.int().positive(),
  kind: z.enum(["file", "attachment", "avatar"]),
  post: z.uuid().optional(),
  id: z.uuid(),
  batch: z.uuid(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const copyTarget = destination.extend({ handle: z.uuid() });
const reading = byId.extend({
  view: z.enum(["discussion", "gallery", "table"]).optional(),
  filter: z.string().max(128).optional(),
  order: z.enum(["oldest", "newest", "grouped"]).optional(),
  cursor: z.string().max(512).optional(),
  target: z.uuid().optional(),
});
const actions = {
  copyPlan: action(copyTarget, copyPlan),
  copy: action(
    copyTarget.extend({
      confirmed: z.boolean(),
      audience: z.string(),
      operation: z.uuid(),
      name: itemName,
    }),
    copy,
  ),
  mediaCode: action(empty, mediaCode),
  links: action(
    z.strictObject({
      ids: group,
      destination: z
        .strictObject({
          member: z.uuid(),
          space: spaceId,
          accessSince: z.int().nonnegative(),
          post: z.uuid().optional(),
        })
        .optional(),
    }),
    links,
  ),
  draftLabels: action(
    z.strictObject({
      members: group,
      citations: byId.extend({ entries: group, before: z.int().positive().optional() }).optional(),
    }),
    draftLabels,
  ),
  folder: action(destination.extend({ name: itemName }), folder),
  organize: action(byId.extend({ name: itemName, version, parent: z.uuid().optional() }), organize),
  drive: action(
    destination.extend({ item: z.uuid().optional(), foldersOnly: z.literal(true).optional() }),
    drive,
  ),
  pending: action(z.strictObject({ space: spaceId }), pending),
  closeBatch: action(z.strictObject({ space: spaceId, batch: z.uuid() }), closeBatch),
  begin: action(upload, begin),
  resume: action(upload, resume),
  trashItem: action(byId.extend({ version, reason: z.string().max(160).optional() }), trashItem),
  eraseItem: action(
    byId.extend({
      version: z.int().optional(),
      removal: z.uuid().optional(),
      fromTrash: z.boolean(),
      confirm: z.boolean(),
    }),
    eraseItem,
  ),
  myPosts: action(empty, myPosts),
  orphans: action(empty, orphans),
  selection: action(space, selection),
  makePrivate: action(
    space.extend({ members: group, managers: group, excluded: group }),
    makePrivate,
  ),
  changes: action(
    reading.extend({
      after: z.int().min(1),
      through: z.int().positive(),
      versions: z.record(z.uuid(), z.int().nonnegative()),
      profiles: z.string().max(64).optional(),
    }),
    changes,
  ),
  home: action(z.strictObject({ descriptions: z.boolean().optional() }), home),
  pin: action(byId.extend({ pinned: z.boolean() }), pinPost),
  lock: action(byId.extend({ locked: z.boolean(), reason }), lock),
  bin: action(z.strictObject({ space: spaceId }), bin),
  trash: action(target.extend({ reason }), trash),
  restore: action(byId.extend({ removal: z.uuid() }), restore),
  erase: action(
    target.extend({ removal: z.uuid().optional(), confirm: z.boolean(), fromTrash: z.boolean() }),
    erase,
  ),
  history: action(byId, history),
  revise: action(document.extend({ id: z.uuid(), version }), revise),
  react: action(byId.extend({ symbol: z.string().max(4), active: z.boolean() }), react),
  unread: action(empty, unread),
  activity: action(empty, activity),
  acknowledge: action(z.strictObject({ post: z.uuid(), through: z.int() }), acknowledge),
  posts: action(
    z.strictObject({ space: spaceId, order: z.enum(["activity", "created"]).optional() }),
    posts,
  ),
  publish: action(
    document.extend({
      space: spaceId,
      post: z.uuid().optional(),
      operation: z.uuid(),
      replyTo: z.uuid().optional(),
    }),
    publish,
  ),
  readPost: action(reading, readPost),
  citations: action(byId.extend({ before: z.int().positive().optional() }), citations),
  overview: action(space.extend({ usage: z.boolean().optional() }), overview),
  editSpace: action(space.extend({ name: spaceName, description, version }), editSpace),
  archive: action(space.extend({ archive: z.boolean(), name: spaceName.optional() }), archive),
  manager: action(space.extend({ member: z.uuid(), appoint: z.boolean() }), manager),
  membership: action(space.extend({ member: z.uuid(), add: z.boolean() }), membership),
  leave: action(space.extend({ confirm: z.boolean() }), leave),
  dispose: action(space.extend({ blind: z.boolean(), confirm: z.boolean() }), dispose),
  follow: action(byId.extend({ following: z.boolean() }), follow),
  createSpace: action(
    z.strictObject({ name: spaceName, description, private: z.boolean() }),
    createSpace,
  ),
  startChange: action(z.strictObject({ email }), startChange),
  changeEmail: action(z.strictObject({ oldCode: pin, newCode: pin }), changeEmail),
  roster: action(empty, roster),
  correctName: action(byId.extend({ realName: z.string().trim().min(1).max(64) }), correctName),
  setOrgAdmin: action(byId.extend({ orgAdmin: z.boolean() }), setOrgAdmin),
  deactivate: action(byId, deactivate),
  reactivate: action(byId, reactivate),
  forceSignOut: action(byId, forceSignOut),
  startRecovery: action(byId.extend({ email, confirmed: z.boolean() }), startRecovery),
  finishRecovery: action(byId.extend({ code: pin }), finishRecovery),
  directory: action(
    z.strictObject({ member: z.uuid().optional(), query: z.string().max(128).optional() }),
    directory,
  ),
  editProfile: action(
    z.strictObject({
      profileVersion: version,
      displayName: z.string().trim().max(64),
      bio: z.string().trim().max(280),
      contacts: z.string().trim().max(512),
    }),
    editProfile,
  ),
  signOut: action(z.strictObject({ all: z.boolean() }), signOut),
  invite: action(
    z.strictObject({
      operation: z.uuid(),
      email: email.optional(),
      uses: z.int().optional(),
      hours: z.int().optional(),
      note: z.string().max(140).optional(),
    }),
    invite,
  ),
  invitations: action(empty, invitations),
  revoke: action(byId, (env, token, { id }) => revoke(env, token, id)),
  requestCode: action(challenge, (env, _token, input) => requestCode(env, input)),
  verifyCode: action(challenge.extend({ code: pin }), async (env, _token, input) =>
    verified(env, await verifyCode(env, input)),
  ),
  join: action(
    z.strictObject({
      proof: z.uuid(),
      realName: z.string().trim().min(1).max(64),
      displayName: z.string().trim().max(64).optional(),
    }),
    async (env, _token, input) => verified(env, await join(env, input)),
  ),
};

export type Calls = {
  [K in keyof typeof actions]: {
    input: z.input<(typeof actions)[K]["schema"]>;
    output: Awaited<ReturnType<(typeof actions)[K]["run"]>>;
  };
};

async function json(request: Request) {
  requireThat(
    request.headers.get("content-type")?.split(";")[0] === "application/json",
    "请以 JSON 格式提交。",
    415,
  );
  const reader = request.body?.getReader();
  requireThat(reader, "请重新提交。", 400);
  const decoder = new TextDecoder();
  let text = "",
    size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1_100_000) {
      await reader.cancel();
      throw new Refusal("内容过长，请精简后重试。", 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new Refusal("内容格式有误，请检查后重试。", 400);
  }
}

const NAV_READS = new Set([
  "posts",
  "readPost",
  "drive",
  "directory",
  "activity",
  "myPosts",
  "draftLabels",
]);
const ATTENTION_WRITES = new Set(["acknowledge", "follow", "trash", "erase", "archive", "leave"]);

async function resolveNavScope(
  env: Env,
  token: string,
  clientScope: string,
  op: () => Promise<unknown>,
  initialResult: unknown,
  initialScope: Awaited<ReturnType<typeof home>>,
  headers: Headers,
) {
  let result = initialResult;
  let scope = initialScope;
  let resultRev = getRevision(result);
  let resultToken = getReadToken(result);
  let scopeToken = getReadToken(scope);
  const skewed = () => resultRev === 0 || !readTokensCompatible(resultToken, scopeToken);
  if (skewed()) {
    result = await op();
    resultRev = getRevision(result);
    resultToken = getReadToken(result);
    if (!readTokensCompatible(resultToken, scopeToken)) {
      scope = await home(env, token);
      scopeToken = getReadToken(scope);
    }
    if (skewed()) {
      if (scopeDigest(scope.me, scope.spaces) !== clientScope) headers.set("X-HQ-Scope", "changed");
      throw new Refusal("权限已变更，请重试。", 409);
    }
  }
  headers.set("X-HQ-Unread", String(scope.unread));
  headers.set("X-HQ-Rev", String(Math.max(scope.revision, resultRev)));
  headers.set(
    "X-HQ-Scope",
    scopeDigest(scope.me, scope.spaces) === clientScope ? "match" : "changed",
  );
  return result;
}

function finalizeResponse(name: string, result: unknown, headers: Headers) {
  if (result && typeof result === "object" && "credential" in result && result.credential) {
    headers.append(
      "Set-Cookie",
      `__Host-hq=${result.credential}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000`,
    );
    return Response.json({ signedIn: true }, { headers });
  }
  if (name === "signOut") {
    headers.set("Set-Cookie", "__Host-hq=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
  }
  return Response.json(result ?? {}, { headers });
}

async function runAction(
  env: Env,
  token: string,
  name: string,
  input: unknown,
  clientScope: string | null,
  headers: Headers,
) {
  if (name === "unread") {
    const state = await unreadWithRevision(env, token);
    headers.set("X-HQ-Unread", String(state.count));
    headers.set("X-HQ-Rev", String(state.revision));
    return state.count;
  }
  const op = actions[name as keyof Calls];
  const run = () => op.run(env, token, input as never);
  // Run live scope & unread verification concurrently with navigation reads
  // so SPA transitions stay revocation-safe in a single HTTP POST.
  const checkScope = !!clientScope && !!token && NAV_READS.has(name);
  const [initialResult, scope] = await Promise.all([
    run(),
    checkScope ? home(env, token) : undefined,
  ]);
  if (checkScope && scope)
    return resolveNavScope(env, token, clientScope, run, initialResult, scope, headers);
  if (token && ATTENTION_WRITES.has(name)) {
    const state = await unreadWithRevision(env, token).catch(() => {
      console.warn(JSON.stringify({ event: "unread-header-failed", action: name }));
      return undefined;
    });
    if (state !== undefined) {
      headers.set("X-HQ-Unread", String(state.count));
      headers.set("X-HQ-Rev", String(state.revision));
    }
  }
  return initialResult;
}

export async function endpoint(
  request: Request,
  env: Env,
  token: string,
  name: string,
  uploadId?: string,
) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const clientScope = request.headers.get("x-hq-scope");
  try {
    requireThat(
      request.method === (uploadId ? "PUT" : "POST") &&
        new URL(request.url).origin === env.ORIGIN &&
        request.headers.get("origin") === env.ORIGIN,
      "请从 HQ 重新打开。",
      403,
    );
    if (uploadId) {
      requireThat(z.uuid().safeParse(uploadId).success);
      return Response.json(await chunk(env, token, uploadId, request), { headers });
    }
    requireThat(Object.hasOwn(actions, name));
    const op = actions[name as keyof Calls];
    const input = op.schema.safeParse(await json(request));
    requireThat(input.success, "请检查填写的内容后重试。", 400);
    const result = await runAction(env, token, name, input.data, clientScope, headers);
    const previous = request.headers.get("X-HQ-List");
    if (previous && canRevalidateList(name) && headers.get("X-HQ-Scope") === "match") {
      const body = JSON.stringify(result);
      if ((await listDigest(body)) === previous) {
        headers.set("X-HQ-List", "match");
        return new Response(null, { status: 204, headers });
      }
      headers.set("Content-Type", "application/json");
      return new Response(body, { headers });
    }
    return finalizeResponse(name, result, headers);
  } catch (error) {
    const expected = error instanceof Refusal;
    if (expected && clientScope && (error.status === 403 || error.status === 404)) {
      headers.set("X-HQ-Scope", "changed");
    }
    if (!expected)
      console.error(
        JSON.stringify({
          event: "request-failed",
          action: Object.hasOwn(actions, name) ? name : "unknown",
        }),
      );
    return Response.json(
      {
        error: expected ? error.message : "暂时无法完成操作，请稍后重试。",
        suggestedName: expected ? error.suggestedName : undefined,
        // Distinguish a denied Post from an older Worker's unknown-action 404.
        action: name === "draftLabels" ? name : undefined,
      },
      { status: expected ? error.status : 503, headers },
    );
  }
}
