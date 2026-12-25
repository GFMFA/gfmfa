import { Hono } from "hono";
import { z } from "zod";
import { compose } from "./codec.ts";
import {
  confirmCreation,
  enqueueNotification,
  prepareSubmission,
  type SubmissionKey,
} from "./confirmations.ts";
import { type C, deny, type Portal, sql, title } from "./core.ts";
import { renderForm } from "./forms.ts";
import { installation, mutate } from "./github.ts";
import {
  flattenPosts,
  type Kind,
  list,
  type Post,
  type Root,
  taxonomy,
  templates,
  thread,
} from "./upstream.ts";

export type Actor = {
  id: string;
  name: string;
  login: string | null;
  github: string | null;
  status: string;
  avatar: string | null;
  sync_avatar: number;
  github_avatar: string | null;
};

type SidecarRow = { node: string; author: string | null };
type AssignmentRow = { node: string; member: string };

export async function loadActors(c: C) {
  return (
    await sql(
      c,
      `SELECT m.id,m.name,m.status,m.avatar,m.sync_avatar,i.github,i.login,i.avatar AS github_avatar
       FROM members m LEFT JOIN identities i ON i.member=m.id`,
    ).all<Actor>()
  ).results;
}

export function resolveAuthor(post: Post, people: Actor[], record?: SidecarRow) {
  return (
    people.find((a) => a.github && a.github === post.author?.id) ??
    people.find((a) => a.id === record?.author)
  );
}

export async function authorizeMember(c: C, post: Post, people: Actor[]) {
  const record = await sql(
    c,
    "SELECT node,author FROM sidecars WHERE node=?",
    post.id,
  ).first<SidecarRow>();
  const person = resolveAuthor(post, people, record ?? undefined);
  if (c.var.member.role !== "admin" && person?.id !== c.var.member.id) deny();
  return person;
}

async function projectThreads(c: C, items: Root[]) {
  if (!items.length) return [];
  const people = await loadActors(c);
  const rootIds = JSON.stringify(items.map((item) => item.id));
  const [sidecarRes, assignRes] = await c.env.DB.batch([
    sql(
      c,
      "SELECT node,author FROM sidecars WHERE root IN (SELECT value FROM json_each(?))",
      rootIds,
    ),
    sql(
      c,
      `SELECT a.node,a.member FROM assignments a
       JOIN members m ON m.id=a.member AND m.status='active'
       WHERE a.node IN (SELECT value FROM json_each(?))`,
      rootIds,
    ),
  ]);
  const records = sidecarRes.results as SidecarRow[];
  const assignments = assignRes.results as AssignmentRow[];

  function show(post: Post): object {
    const record = records.find((r) => r.node === post.id);
    const person = resolveAuthor(post, people, record);
    const { bodyHTML: _, ...fields } = post;
    return {
      ...fields,
      author: person ?? post.author,
      canEdit: c.var.member.role === "admin" || person?.id === c.var.member.id,
      replies: post.replies?.nodes.map(show),
    };
  }

  return items.map((item) => {
    const assignedIds = new Set(assignments.filter((a) => a.node === item.id).map((a) => a.member));
    return {
      ...show(item),
      assignees: people.filter((p) => p.status === "active" && assignedIds.has(p.id)),
      comments: item.comments.nodes?.map(show),
      count: item.comments.totalCount,
    };
  });
}

const route = "/:kind{issues|discussions}";
const kindOf = (c: C) => z.enum(["issues", "discussions"]).parse(c.req.param("kind"));
const assignmentsSchema = z.array(z.uuid()).max(10).default([]);

const createSchema = z.object({
  requestId: z.uuid().optional(),
  title,
  body: z.string().trim().max(60000).default(""),
  type: title.optional(),
  category: title.optional(),
  labels: z.array(title).default([]),
  assigned: assignmentsSchema,
  reference: z.url().optional(),
  form: z.int().nonnegative().optional(),
  values: z.array(z.unknown()).default([]),
});

const actionSchema = z.object({
  requestId: z.uuid().optional(),
  action: z.enum(["edit", "delete", "comment", "state", "assign", "answer"]),
  node: title.optional(),
  body: z.string().trim().min(1).max(60000).optional(),
  title: title.optional(),
  assigned: assignmentsSchema,
  state: z.enum(["OPEN", "CLOSED"]).optional(),
  remove: z.boolean().default(false),
});
type Action = z.infer<typeof actionSchema>;

function activeMemberIds(people: Actor[], ids: string[]) {
  const unique = [...new Set(ids)];
  const active = people.filter((p) => p.status === "active" && unique.includes(p.id));
  if (active.length !== unique.length) deny(400);
  return unique;
}

async function resolveIssueInput(c: C, app: string, input: z.infer<typeof createSchema>) {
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

async function loadThread(c: C, token: string) {
  const item = await thread(
    c.env,
    token,
    kindOf(c),
    z.coerce.number().int().positive().parse(c.req.param("number")),
  );
  if (!item) deny(404);
  return item;
}

function targetOf(item: Root, data: Action) {
  if (!data.node || data.node === item.id) return item;
  const target = flattenPosts(item).find((p) => p.id === data.node);
  if (!target) deny(404);
  return target;
}

async function createComment(
  c: C,
  key: SubmissionKey,
  kind: Kind,
  app: string,
  item: Root,
  target: Post,
  data: Action,
  activePeople: Actor[],
) {
  if (!data.body) deny(400);
  const replyToId = target === item ? undefined : target.id;
  if (replyToId && (kind === "issues" || !item.comments.nodes.includes(target))) deny(400);
  const content = compose(data.body, activePeople);
  return confirmCreation(
    c,
    key,
    { kind, root: item.id, mentions: content.targets, assigned: [] },
    async () => {
      const node =
        kind === "issues"
          ? (
              await mutate<{ commentEdge: { node: { id: string } } }>(
                app,
                "addComment",
                { subjectId: item.id, body: content.body },
                "commentEdge{node{id}}",
              )
            ).commentEdge.node.id
          : (
              await mutate<{ comment: { id: string } }>(
                app,
                "addDiscussionComment",
                { discussionId: item.id, replyToId, body: content.body },
                "comment{id}",
              )
            ).comment.id;
      return { id: node, number: item.number };
    },
  );
}

async function editPost(
  c: C,
  kind: Kind,
  app: string,
  item: Root,
  target: Post,
  data: Action,
  activePeople: Actor[],
) {
  if (!data.body) deny(400);
  const content = compose(data.body, activePeople);
  const isRoot = target === item;
  const isIssue = kind === "issues";
  const nodeId = target.id;
  if (isRoot && isIssue) {
    await mutate(app, "updateIssue", { id: nodeId, body: content.body, title: data.title });
  } else if (isRoot) {
    await mutate(app, "updateDiscussion", {
      discussionId: nodeId,
      body: content.body,
      title: data.title,
    });
  } else if (isIssue) {
    await mutate(app, "updateIssueComment", { id: nodeId, body: content.body });
  } else {
    await mutate(app, "updateDiscussionComment", { commentId: nodeId, body: content.body });
  }
  await sql(
    c,
    `INSERT INTO sidecars(node,root,kind,number,mentions) VALUES(?,?,?,?,?)
     ON CONFLICT(node) DO UPDATE SET mentions=excluded.mentions`,
    nodeId,
    item.id,
    kind,
    item.number,
    JSON.stringify(content.targets),
  ).run();
  await enqueueNotification(c.env, {
    kind,
    number: item.number,
    node: nodeId,
    actor: c.var.member.id,
    reason: "edit",
    targets: content.targets,
  });
  return { id: nodeId, number: item.number };
}

async function updateAssignments(c: C, item: Root, assignedIds: string[]) {
  const existing = (
    await sql(c, "SELECT member FROM assignments WHERE node=?", item.id).all<{ member: string }>()
  ).results.map((r) => r.member);
  const previous = new Set(existing);
  const added = assignedIds.filter((memberId) => !previous.has(memberId));

  const statements: D1PreparedStatement[] = [
    sql(
      c,
      `INSERT INTO sidecars(node,root,kind,number,assigned_seq) VALUES(?,?,'issues',?,1)
       ON CONFLICT(node) DO UPDATE SET assigned_seq=sidecars.assigned_seq+1`,
      item.id,
      item.id,
      item.number,
    ),
    sql(c, "DELETE FROM assignments WHERE node=?", item.id),
    ...assignedIds.map((memberId) =>
      sql(c, "INSERT INTO assignments(node,member) VALUES(?,?)", item.id, memberId),
    ),
  ];
  await c.env.DB.batch(statements);
  if (added.length) {
    await enqueueNotification(c.env, {
      kind: "issues",
      number: item.number,
      node: item.id,
      actor: c.var.member.id,
      reason: "assign",
      targets: added,
    });
  }
  return { id: item.id, number: item.number };
}

async function deletePost(app: string, kind: Kind, item: Root, target: Post) {
  const nodeId = target.id;
  if (target === item && kind === "issues") {
    await mutate(app, "deleteIssue", { issueId: nodeId });
    return;
  }
  const op =
    target === item
      ? "deleteDiscussion"
      : kind === "issues"
        ? "deleteIssueComment"
        : "deleteDiscussionComment";
  await mutate(app, op, { id: nodeId });
}

export const collaboration = new Hono<Portal>();

collaboration.get("/options", async (c) => {
  const app = await installation(c.env);
  const [repo, catalog] = await Promise.all([taxonomy(c.env, app), templates(c.env, app)]);
  const { diagnostics, ...publicCatalog } = catalog;
  return c.json({
    ...repo,
    ...publicCatalog,
    ...(c.var.member.role === "admin" ? { diagnostics } : {}),
  });
});

collaboration.get(route, async (c) => {
  const page = await list(
    c.env,
    await installation(c.env),
    kindOf(c),
    c.req.query("cursor") ?? null,
  );
  return c.json({ ...page, nodes: await projectThreads(c, page.nodes) });
});

collaboration.get(`${route}/:number`, async (c) => {
  const item = await loadThread(c, await installation(c.env));
  await sql(c, "DELETE FROM unread WHERE root=? AND member=?", item.id, c.var.member.id).run();
  return c.json((await projectThreads(c, [item]))[0]);
});

collaboration.post(route, async (c) => {
  const kind = kindOf(c);
  const input = createSchema.parse(await c.req.json());
  const { key, previous } = await prepareSubmission(c, input);
  if (previous) return c.json(previous);
  const app = await installation(c.env);
  const repo = await taxonomy(c.env, app);
  if (kind === "issues") await resolveIssueInput(c, app, input);
  if (!input.body) deny(400);
  const people = await loadActors(c);
  const activePeople = people.filter((p) => p.status === "active");
  const assigned = kind === "issues" ? activeMemberIds(people, input.assigned) : [];
  const content = compose(input.body, activePeople);
  const base = { repositoryId: repo.id, title: input.title, body: content.body };
  const labelIds = repo.labels.nodes.filter((l) => input.labels.includes(l.name)).map((l) => l.id);
  type Created = { id: string; number: number };

  if (kind === "issues") {
    const type = repo.issueTypes.nodes.find((t) => t.name === (input.type ?? "Task"));
    if (!type) deny(400);
    return c.json(
      await confirmCreation(
        c,
        key,
        { kind, mentions: content.targets, assigned },
        async () =>
          (
            await mutate<{ issue: Created }>(
              app,
              "createIssue",
              { ...base, issueTypeId: type.id, labelIds },
              "issue{id number}",
            )
          ).issue,
      ),
    );
  }

  const category = repo.discussionCategories.nodes.find((t) => t.id === input.category);
  if (!category || category.slug === "polls") deny(400);
  return c.json(
    await confirmCreation(
      c,
      key,
      { kind, mentions: content.targets, assigned: [], labels: { token: app, ids: labelIds } },
      async () =>
        (
          await mutate<{ discussion: Created }>(
            app,
            "createDiscussion",
            { ...base, categoryId: category.id },
            "discussion{id number}",
          )
        ).discussion,
    ),
  );
});

collaboration.post(`${route}/:number`, async (c) => {
  const kind = kindOf(c);
  const data = actionSchema.parse(await c.req.json());
  const creation = data.action === "comment" ? await prepareSubmission(c, data) : null;
  if (creation?.previous) return c.json(creation.previous);
  const app = await installation(c.env);
  const item = await loadThread(c, app);
  if (item.poll) deny();
  const target = targetOf(item, data);
  const people = await loadActors(c);
  const activePeople = people.filter((p) => p.status === "active");

  if (data.action === "answer") await authorizeMember(c, item, people);
  if (["edit", "delete", "state", "assign"].includes(data.action)) {
    await authorizeMember(c, target, people);
  }
  if (["state", "assign"].includes(data.action) && (target !== item || kind !== "issues")) {
    deny(400);
  }

  switch (data.action) {
    case "comment":
      if (!creation) deny(400);
      return c.json(
        await createComment(c, creation.key, kind, app, item, target, data, activePeople),
      );
    case "edit":
      return c.json(await editPost(c, kind, app, item, target, data, activePeople));
    case "assign":
      return c.json(await updateAssignments(c, item, activeMemberIds(people, data.assigned)));
    case "state":
      if (!data.state) deny(400);
      await mutate(app, "updateIssue", { id: item.id, state: data.state });
      await enqueueNotification(c.env, {
        kind,
        number: item.number,
        node: item.id,
        actor: c.var.member.id,
        reason: "state",
      });
      return c.json({ id: item.id, number: item.number });
    case "delete":
      await deletePost(app, kind, item, target);
      return c.json({});
    case "answer":
      if (!item.category?.isAnswerable || target === item) deny(400);
      await mutate(
        app,
        data.remove ? "unmarkDiscussionCommentAsAnswer" : "markDiscussionCommentAsAnswer",
        { id: target.id },
      );
      return c.json({});
  }
});
