import { Hono } from "hono";
import { z } from "zod";
import { assets, attribute, compose, strip } from "./codec.ts";
import { type C, deny, type Portal, sql, title } from "./core.ts";
import { renderForm } from "./forms.ts";
import { direct, installation, mutate, recipient } from "./github.ts";
import { change, type Key, submission, submit } from "./submissions.ts";
import { type Kind, list, type Post, type Root, taxonomy, templates, thread } from "./upstream.ts";

type Actor = {
  id: string;
  name: string;
  login: string | null;
  github: string | null;
  status: string;
};
type RecordData = { node: string; author: string | null; revised: number; local: string };
export async function actors(c: C) {
  return (
    await sql(
      c,
      "SELECT m.id,m.name,m.status,i.github,CASE WHEN i.access!='none' THEN i.login END AS login FROM members m LEFT JOIN identities i ON i.member=m.id",
    ).all<Actor>()
  ).results;
}
function author(item: Post, people: Actor[], record?: RecordData) {
  return (
    people.find((a) => a.github && a.github === item.author?.id) ??
    people.find((a) => a.id === record?.author)
  );
}
async function project(c: C, items: Root[]) {
  const people = await actors(c);
  const ids = items.map((item) => item.id);
  const records = (
    await sql(
      c,
      "SELECT * FROM sidecars WHERE root IN (SELECT value FROM json_each(?))",
      JSON.stringify(ids),
    ).all<RecordData>()
  ).results;
  function show(post: Post): object {
    const record = records.find((r) => r.node === post.id);
    const person = author(post, people, record);
    const { bodyHTML: _, ...fields } = post;
    return {
      ...fields,
      body: strip(post.body).body,
      author: person ?? post.author,
      canEdit: c.var.member.role === "admin" || person?.id === c.var.member.id,
      replies: post.replies?.nodes.map(show),
    };
  }
  return items.map((item) => {
    const local: string[] = JSON.parse(records.find((r) => r.node === item.id)?.local ?? "[]");
    return {
      ...show(item),
      assignees: people.filter(
        (p) => local.includes(p.id) || item.assignees?.nodes.some((a) => a.id === p.github),
      ),
      comments: item.comments.nodes?.map(show),
      count: item.comments.totalCount,
    };
  });
}
const route = "/:kind{issues|discussions}";
const kindOf = (c: C) => z.enum(["issues", "discussions"]).parse(c.req.param("kind"));
export const collaboration = new Hono<Portal>();
collaboration.get("/options", async (c) => {
  const token = await installation(c.env);
  return c.json({ ...(await taxonomy(c.env, token)), ...(await templates(c.env, token)) });
});
collaboration.get(route, async (c) => {
  const page = await list(
    c.env,
    await installation(c.env),
    kindOf(c),
    c.req.query("cursor") ?? null,
  );
  return c.json({ ...page, nodes: await project(c, page.nodes) });
});
async function load(c: C, token: string) {
  const item = await thread(
    c.env,
    token,
    kindOf(c),
    z.coerce.number().int().positive().parse(c.req.param("number")),
  );
  if (!item) deny(404);
  return item;
}
collaboration.get(`${route}/:number`, async (c) => {
  const item = await load(c, await installation(c.env));
  await sql(c, "DELETE FROM unread WHERE root=? AND member=?", item.id, c.var.member.id).run();
  return c.json((await project(c, [item]))[0]);
});
const assignments = z.array(z.uuid()).max(10).default([]);
const create = z.object({
  requestId: z.uuid().optional(),
  title,
  body: z.string().trim().max(60000).default(""),
  type: title.optional(),
  category: title.optional(),
  labels: z.array(title).default([]),
  assigned: assignments,
  reference: z.url().optional(),
  form: z.int().nonnegative().optional(),
  values: z.array(z.unknown()).default([]),
});
async function resolveTargets(
  c: C,
  token: string,
  people: Actor[],
  body: string | undefined,
  assigned: string[],
) {
  const ids = new Set([...compose(body ?? "", people).targets, ...assigned]);
  if (ids.size > 50) deny(400);
  for (const p of people)
    if (p.github && ids.has(p.id))
      p.login = p.status === "active" ? await recipient(c, token, p.github) : null;
}
function assign(people: Actor[], ids: string[]) {
  const selected = people.filter((p) => ids.includes(p.id) && p.status === "active");
  if (selected.length !== ids.length) deny(400);
  return {
    local: selected.filter((p) => !p.login),
    assigneeIds: selected.filter((p) => p.login).map((p) => p.github),
  };
}
async function protect(c: C, body: string) {
  const ids = assets(body, c.env.ORIGIN);
  if (!ids.length) return;
  // Restart grace before publication. A concurrent collector can no longer claim these files.
  const result = await sql(
    c,
    "UPDATE assets SET orphan=NULL WHERE status='active' AND id IN (SELECT value FROM json_each(?)) RETURNING id",
    JSON.stringify(ids),
  ).all();
  if (result.results.length !== ids.length) deny(409);
}
async function issueInput(c: C, app: string, input: z.infer<typeof create>) {
  const { forms, blank } = await templates(c.env, app);
  if (input.form === undefined) {
    if (!blank) deny(400);
    return;
  }
  const form = forms[input.form];
  if (!form) deny(400);
  try {
    input.body = renderForm(form, input.values);
  } catch {
    deny(400);
  }
  input.type ??= form.type;
  input.labels.push(...form.labels);
  if (input.reference) input.body += `\n\n${input.reference}`;
}
collaboration.post(route, async (c) => {
  const kind = kindOf(c);
  const input = create.parse(await c.req.json());
  const { key, previous } = await submission(c, input);
  if (previous) return c.json(previous);
  const app = await installation(c.env);
  const repo = await taxonomy(c.env, app);
  if (kind === "issues") await issueInput(c, app, input);
  if (!input.body) deny(400);
  const people = await actors(c);
  await resolveTargets(c, app, people, input.body, input.assigned);
  const { local, assigneeIds } = assign(people, kind === "issues" ? input.assigned : []);
  const token = await direct(c);
  const content = compose(
    input.body,
    people.filter((p) => p.status === "active"),
  );
  const body = attribute(content.body, token ? null : c.var.member, local);
  await protect(c, body);
  const base = { repositoryId: repo.id, title: input.title, body };
  const labelIds = repo.labels.nodes.filter((l) => input.labels.includes(l.name)).map((l) => l.id);
  type Created = { id: string; number: number };
  const intent = {
    kind,
    proxy: !token,
    body,
    local: local.map((p) => p.id),
    mentions: content.targets,
    assigned: kind === "issues" ? input.assigned : [],
  };
  const credential = token ?? app;
  if (kind === "issues") {
    const type = repo.issueTypes.nodes.find((t) => t.name === (input.type ?? "Task"));
    if (!type) deny(400);
    return c.json(
      await submit(
        c,
        key,
        intent,
        async () =>
          (
            await mutate<{ issue: Created }>(
              credential,
              "createIssue",
              { ...base, issueTypeId: type.id, labelIds, assigneeIds },
              "issue{id number}",
            )
          ).issue,
      ),
    );
  }
  const category = repo.discussionCategories.nodes.find((t) => t.id === input.category);
  if (!category || category.slug === "polls") deny(400);
  const item = await submit(
    c,
    key,
    { ...intent, labels: { token: credential, ids: labelIds } },
    async () =>
      (
        await mutate<{ discussion: Created }>(
          credential,
          "createDiscussion",
          { ...base, categoryId: category.id },
          "discussion{id number}",
        )
      ).discussion,
  );
  return c.json(item);
});
const actionSchema = z.object({
  requestId: z.uuid().optional(),
  action: z.enum(["edit", "delete", "comment", "state", "assign", "answer", "reaction", "vote"]),
  node: title.optional(),
  body: z.string().trim().min(1).max(60000).optional(),
  title: title.optional(),
  assigned: assignments,
  state: z.enum(["OPEN", "CLOSED"]).optional(),
  remove: z.boolean().default(false),
  reaction: z
    .enum(["THUMBS_UP", "THUMBS_DOWN", "LAUGH", "HOORAY", "CONFUSED", "HEART", "ROCKET", "EYES"])
    .optional(),
});
type Action = z.infer<typeof actionSchema>;
async function ownerOf(c: C, post: Post, people: Actor[]) {
  const record = await sql(c, "SELECT * FROM sidecars WHERE node=?", post.id).first<RecordData>();
  return { record, person: author(post, people, record ?? undefined) };
}
export async function authorize(c: C, post: Post, people: Actor[]) {
  const { person } = await ownerOf(c, post, people);
  if (c.var.member.role !== "admin" && person?.id !== c.var.member.id) deny();
}
function targetOf(item: Root, data: Action) {
  if (!data.node || data.node === item.id) return item;
  const target = item.comments.nodes
    .flatMap((p) => [p, ...(p.replies?.nodes ?? [])])
    .find((p) => p.id === data.node);
  if (!target) deny(404);
  return target;
}
async function comment(
  c: C,
  key: Key,
  kind: Kind,
  token: string | null,
  app: string,
  item: Root,
  target: Post,
  data: Action,
  people: Actor[],
) {
  if (!data.body) deny(400);
  const replyToId = target === item ? undefined : target.id;
  if (replyToId && (kind === "issues" || !item.comments.nodes.includes(target))) deny(400);
  const content = compose(data.body, people);
  const body = attribute(content.body, token ? null : c.var.member, []);
  await protect(c, body);
  return submit(
    c,
    key,
    {
      kind,
      root: item.id,
      proxy: !token,
      body,
      local: [],
      mentions: content.targets,
      assigned: [],
    },
    async () => {
      const node =
        kind === "issues"
          ? (
              await mutate<{ commentEdge: { node: { id: string } } }>(
                token ?? app,
                "addComment",
                { subjectId: item.id, body },
                "commentEdge{node{id}}",
              )
            ).commentEdge.node.id
          : (
              await mutate<{ comment: { id: string } }>(
                token ?? app,
                "addDiscussionComment",
                { discussionId: item.id, replyToId, body },
                "comment{id}",
              )
            ).comment.id;
      return { id: node, number: item.number };
    },
  );
}
// An assignment rewrites the GitHub body. Capture its revision before reading that body.
async function assignmentRevision(c: C, kind: Kind) {
  const number = z.coerce.number().int().positive().parse(c.req.param("number"));
  return (
    (await sql(
      c,
      "SELECT revised FROM sidecars WHERE kind=? AND number=? AND node=root",
      kind,
      number,
    ).first<number>("revised")) ?? 0
  );
}
async function update(
  c: C,
  kind: Kind,
  credential: string,
  item: Root,
  target: Post,
  data: Action,
  people: Actor[],
  snapshot?: number,
) {
  const root = target === item;
  const issue = kind === "issues";
  const { record, person } = await ownerOf(c, target, people);
  const localIds: string[] = JSON.parse(record?.local ?? "[]");
  const assigned =
    data.action === "assign"
      ? assign(
          people.filter((p) => p.status === "active"),
          data.assigned,
        )
      : null;
  const previous = new Set(localIds);
  for (const native of item.assignees?.nodes ?? []) {
    const known = people.find((p) => p.github === native.id && p.status === "active");
    if (known) previous.add(known.id);
    else assigned?.assigneeIds.push(native.id);
  }
  const added = assigned ? data.assigned.filter((key) => !previous.has(key)) : [];
  const local = assigned?.local ?? people.filter((p) => localIds.includes(p.id));
  if (!assigned && !data.body) deny(400);
  const content = compose(assigned ? strip(target.body).body : (data.body ?? ""), people);
  const body = attribute(content.body, record?.author && person ? person : null, local);
  await protect(c, body);
  const id = target.id;
  return change(
    c,
    {
      kind,
      number: item.number,
      root: item.id,
      node: id,
      reason: assigned ? "assign" : "edit",
      body,
      revised: snapshot ?? record?.revised ?? 0,
      local: local.map((p) => p.id),
      mentions: content.targets,
      assigned: added,
    },
    () => {
      if (root && issue)
        return mutate(credential, "updateIssue", {
          id,
          body,
          title: data.title,
          assigneeIds: assigned?.assigneeIds,
        });
      if (root)
        return mutate(credential, "updateDiscussion", {
          discussionId: id,
          body,
          title: data.title,
        });
      if (issue) return mutate(credential, "updateIssueComment", { id, body });
      return mutate(credential, "updateDiscussionComment", { commentId: id, body });
    },
  );
}
async function remove(credential: string, kind: Kind, item: Root, target: Post) {
  const id = target.id;
  if (target === item && kind === "issues")
    await mutate(credential, "deleteIssue", { issueId: id });
  else
    await mutate(
      credential,
      target === item
        ? "deleteDiscussion"
        : kind === "issues"
          ? "deleteIssueComment"
          : "deleteDiscussionComment",
      { id },
    );
}
async function authorizeAction(
  c: C,
  kind: Kind,
  action: Action["action"],
  item: Root,
  target: Post,
  people: Actor[],
) {
  if (action === "answer") await authorize(c, item, people);
  if (["edit", "delete", "state", "assign"].includes(action)) await authorize(c, target, people);
  if (["state", "assign"].includes(action) && (target !== item || kind !== "issues")) deny(400);
}
collaboration.post(`${route}/:number`, async (c) => {
  const kind = kindOf(c);
  const data = actionSchema.parse(await c.req.json());
  const creation = data.action === "comment" ? await submission(c, data) : null;
  if (creation?.previous) return c.json(creation.previous);
  const app = await installation(c.env);
  const snapshot = data.action === "assign" ? await assignmentRevision(c, kind) : undefined;
  const item = await load(c, app);
  if (item.poll) deny();
  const target = targetOf(item, data);
  const people = await actors(c);
  const action = data.action;
  await authorizeAction(c, kind, action, item, target, people);
  await resolveTargets(c, app, people, data.body, data.assigned);
  const token = await direct(c);
  const credential = token ?? app;
  const id = target.id;
  switch (action) {
    case "edit":
    case "assign":
      return c.json(await update(c, kind, credential, item, target, data, people, snapshot));
    case "state":
      if (!data.state) deny(400);
      return c.json(
        await change(
          c,
          { kind, number: item.number, node: id, root: item.id, reason: "state" },
          () => mutate(credential, "updateIssue", { id, state: data.state }),
        ),
      );
    case "comment":
      if (!creation) deny(400);
      return c.json(await comment(c, creation.key, kind, token, app, item, target, data, people));
    case "delete":
      await remove(credential, kind, item, target);
      break;
    case "answer":
      if (!item.category?.isAnswerable || target === item) deny(400);
      await mutate(
        credential,
        data.remove ? "unmarkDiscussionCommentAsAnswer" : "markDiscussionCommentAsAnswer",
        { id },
      );
      break;
    case "reaction":
      if (!token || !data.reaction) deny();
      await mutate(token, data.remove ? "removeReaction" : "addReaction", {
        subjectId: id,
        content: data.reaction,
      });
      break;
    case "vote":
      if (!token || kind === "issues") deny();
      await mutate(token, data.remove ? "removeUpvote" : "addUpvote", { subjectId: id });
      break;
  }
  return c.json({});
});
