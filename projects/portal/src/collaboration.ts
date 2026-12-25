import { Hono } from "hono";
import { z } from "zod";
import { compose } from "./codec.ts";
import {
  confirmCreation,
  dispatchOutboxEntry,
  enqueueNotification,
  prepareSubmission,
  type SubmissionKey,
} from "./confirmations.ts";
import { type C, deny, now, type Portal, sql, title } from "./core.ts";
import { FormValidationError, renderForm } from "./forms.ts";
import { installation, mutate } from "./github.ts";
import {
  type Contribution,
  flattenContributions,
  type Kind,
  list,
  type RootThread,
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

export function resolveAuthor<T extends { id: string; github: string | null }>(
  contribution: Pick<Contribution, "id" | "author">,
  people: readonly T[],
  record?: SidecarRow,
) {
  return (
    people.find((a) => a.github && a.github === contribution.author?.id) ??
    people.find((a) => a.id === record?.author)
  );
}

export async function authorizeMember(c: C, contribution: Contribution, people: Actor[]) {
  const record = await sql(
    c,
    "SELECT node,author FROM sidecars WHERE node=?",
    contribution.id,
  ).first<SidecarRow>();
  const person = resolveAuthor(contribution, people, record ?? undefined);
  if (c.var.member.role !== "admin" && person?.id !== c.var.member.id) deny();
  return person;
}

async function projectThreads(c: C, items: RootThread[]) {
  if (!items.length) return [];
  const people = await loadActors(c);
  const rootIds = JSON.stringify(items.map((rootThread) => rootThread.id));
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

  function show(contribution: Contribution): object {
    const record = records.find((r) => r.node === contribution.id);
    const person = resolveAuthor(contribution, people, record);
    const { bodyHTML: _, ...fields } = contribution;
    return {
      ...fields,
      author: person ?? contribution.author,
      canEdit: c.var.member.role === "admin" || person?.id === c.var.member.id,
      replies: contribution.replies?.nodes.map(show),
    };
  }

  return items.map((rootThread) => {
    const assignedIds = new Set(
      assignments.filter((a) => a.node === rootThread.id).map((a) => a.member),
    );
    return {
      ...show(rootThread),
      assignees: people.filter((p) => p.status === "active" && assignedIds.has(p.id)),
      comments: rootThread.comments.nodes?.map(show),
      count: rootThread.comments.totalCount,
    };
  });
}

const route = "/:kind{issues|discussions}";
const kindOf = (c: C) => z.enum(["issues", "discussions"]).parse(c.req.param("kind"));
const assignmentsSchema = z.array(z.uuid()).max(10).default([]);
const nonBlankBody = z
  .string()
  .max(60000)
  .refine((v) => v.trim().length > 0);

const createSchema = z.object({
  requestId: z.uuid().optional(),
  title,
  body: z.string().max(60000).default(""),
  type: title.optional(),
  category: title.optional(),
  labels: z.array(title).default([]),
  assigned: assignmentsSchema,
  reference: z.url().optional(),
  form: title.optional(),
  values: z.array(z.unknown()).default([]),
});

const actionSchema = z.object({
  requestId: z.uuid().optional(),
  action: z.enum(["edit", "delete", "comment", "state", "assign", "answer"]),
  node: title.optional(),
  body: nonBlankBody.optional(),
  title: title.optional(),
  assigned: assignmentsSchema,
  state: z.enum(["OPEN", "CLOSED"]).optional(),
  remove: z.boolean().default(false),
});
type Action = z.infer<typeof actionSchema>;

type MutationContext = {
  c: C;
  kind: Kind;
  installationToken: string;
  rootThread: RootThread;
  target: Contribution;
  data: Action;
  activePeople: Actor[];
};

function activeMemberIds(people: Actor[], ids: string[]) {
  const unique = [...new Set(ids)];
  const active = people.filter((p) => p.status === "active" && unique.includes(p.id));
  if (active.length !== unique.length) deny(400);
  return unique;
}

async function resolveIssueInput(
  c: C,
  installationToken: string,
  input: z.infer<typeof createSchema>,
) {
  const { forms, blank } = await templates(c.env, installationToken);
  if (input.form === undefined) {
    if (!blank) deny(400);
    return;
  }
  const form = forms.find((candidate) => candidate.file === input.form);
  if (!form) deny(400);
  try {
    input.body = renderForm(form, input.values);
  } catch (error) {
    if (error instanceof FormValidationError) deny(400);
    throw error;
  }
  input.type ??= form.type;
  input.labels.push(...form.labels);
  if (input.reference) input.body += `\n\n${input.reference}`;
}

async function loadThread(c: C, token: string) {
  const rootThread = await thread(
    c.env,
    token,
    kindOf(c),
    z.coerce.number().int().positive().parse(c.req.param("number")),
  );
  if (!rootThread) deny(404);
  return rootThread;
}

function targetOf(rootThread: RootThread, data: Action) {
  if (!data.node || data.node === rootThread.id) return rootThread;
  const target = flattenContributions(rootThread).find((p) => p.id === data.node);
  if (!target) deny(404);
  return target;
}

async function createComment(ctx: MutationContext, key: SubmissionKey) {
  const { c, kind, installationToken, rootThread, target, data, activePeople } = ctx;
  if (!data.body) deny(400);
  const replyToId = target === rootThread ? undefined : target.id;
  if (replyToId && (kind === "issues" || !rootThread.comments.nodes.includes(target))) deny(400);
  const content = compose(data.body, activePeople);
  return confirmCreation(
    c,
    key,
    { kind, root: rootThread.id, mentions: content.targets, assigned: [] },
    async () => {
      const node =
        kind === "issues"
          ? (
              await mutate<{ commentEdge: { node: { id: string } } }>(
                installationToken,
                "addComment",
                { subjectId: rootThread.id, body: content.body },
                "commentEdge{node{id}}",
              )
            ).commentEdge.node.id
          : (
              await mutate<{ comment: { id: string } }>(
                installationToken,
                "addDiscussionComment",
                { discussionId: rootThread.id, replyToId, body: content.body },
                "comment{id}",
              )
            ).comment.id;
      return { id: node, number: rootThread.number };
    },
  );
}

async function recordPortalAction(
  c: C,
  kind: Kind,
  rootThread: RootThread,
  nodeId: string,
  action: "closed" | "reopened" | "edited",
  mentions?: string[],
) {
  try {
    if (mentions) {
      await sql(
        c,
        `INSERT INTO sidecars(node,root,kind,number,mentions,mentions_seq,last_actor,last_action,last_action_at)
         VALUES(?,?,?,?,?,1,?,?,?)
         ON CONFLICT(node) DO UPDATE SET
           mentions=excluded.mentions,
           mentions_seq=sidecars.mentions_seq+1,
           last_actor=excluded.last_actor,
           last_action=excluded.last_action,
           last_action_at=excluded.last_action_at`,
        nodeId,
        rootThread.id,
        kind,
        rootThread.number,
        JSON.stringify(mentions),
        c.var.member.id,
        action,
        now(),
      ).run();
    } else {
      await sql(
        c,
        `INSERT INTO sidecars(node,root,kind,number,last_actor,last_action,last_action_at)
         VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(node) DO UPDATE SET
           last_actor=excluded.last_actor,
           last_action=excluded.last_action,
           last_action_at=excluded.last_action_at`,
        nodeId,
        rootThread.id,
        kind,
        rootThread.number,
        c.var.member.id,
        action,
        now(),
      ).run();
    }
  } catch {
    console.error({ event: "sidecar_followup_failed", node: nodeId });
  }
}

async function editContribution(ctx: MutationContext) {
  const { c, kind, installationToken, rootThread, target, data, activePeople } = ctx;
  if (!data.body) deny(400);
  const content = compose(data.body, activePeople);
  const isRoot = target === rootThread;
  const isIssue = kind === "issues";
  const nodeId = target.id;
  if (isRoot && isIssue) {
    await mutate(installationToken, "updateIssue", {
      id: nodeId,
      body: content.body,
      title: data.title,
    });
  } else if (isRoot) {
    await mutate(installationToken, "updateDiscussion", {
      discussionId: nodeId,
      body: content.body,
      title: data.title,
    });
  } else if (isIssue) {
    await mutate(installationToken, "updateIssueComment", { id: nodeId, body: content.body });
  } else {
    await mutate(installationToken, "updateDiscussionComment", {
      commentId: nodeId,
      body: content.body,
    });
  }
  await recordPortalAction(c, kind, rootThread, nodeId, "edited", content.targets);
  await enqueueNotification(c.env, {
    kind,
    number: rootThread.number,
    node: nodeId,
    actor: c.var.member.id,
    reason: "edit",
    targets: content.targets,
  });
  return { id: nodeId, number: rootThread.number };
}

async function updateAssignments(c: C, rootThread: RootThread, assignedIds: string[]) {
  const encoded = JSON.stringify(assignedIds);
  // Compute newly added Assignees and enqueue notification atomically inside one D1 batch.
  const [, outboxResult] = await c.env.DB.batch([
    sql(
      c,
      `INSERT INTO sidecars(node,root,kind,number,assigned_seq) VALUES(?,?,'issues',?,1)
       ON CONFLICT(node) DO UPDATE SET assigned_seq=sidecars.assigned_seq+1`,
      rootThread.id,
      rootThread.id,
      rootThread.number,
    ),
    sql(
      c,
      `INSERT INTO outbox(payload)
       SELECT json_object(
         'kind', 'issues',
         'number', ?,
         'node', ?,
         'actor', ?,
         'reason', 'assign',
         'targets', json(added)
       )
       FROM (
         SELECT json_group_array(value) AS added
         FROM json_each(?)
         WHERE value NOT IN (SELECT member FROM assignments WHERE node=?)
       )
       WHERE json_array_length(added) > 0
       RETURNING sequence, payload`,
      rootThread.number,
      rootThread.id,
      c.var.member.id,
      encoded,
      rootThread.id,
    ),
    sql(c, "DELETE FROM assignments WHERE node=?", rootThread.id),
    sql(
      c,
      "INSERT INTO assignments(node,member) SELECT ?, value FROM json_each(?)",
      rootThread.id,
      encoded,
    ),
  ]);

  const queued = (outboxResult.results as { sequence: number; payload: string }[])[0];
  if (queued) {
    await dispatchOutboxEntry(c.env, queued.sequence, JSON.parse(queued.payload));
  }
  return { id: rootThread.id, number: rootThread.number };
}

async function deleteContribution(
  installationToken: string,
  kind: Kind,
  rootThread: RootThread,
  target: Contribution,
) {
  const nodeId = target.id;
  if (target === rootThread && kind === "issues") {
    await mutate(installationToken, "deleteIssue", { issueId: nodeId });
    return;
  }
  const op =
    target === rootThread
      ? "deleteDiscussion"
      : kind === "issues"
        ? "deleteIssueComment"
        : "deleteDiscussionComment";
  await mutate(installationToken, op, { id: nodeId });
}

async function cleanupDeletedSidecars(c: C, rootThread: RootThread, target: Contribution) {
  try {
    if (target === rootThread) {
      await c.env.DB.batch([
        sql(c, "DELETE FROM sidecars WHERE root=?", rootThread.id),
        sql(c, "DELETE FROM unread WHERE root=?", rootThread.id),
      ]);
      return;
    }
    const nodeIds = [target.id, ...(target.replies?.nodes.map((r) => r.id) ?? [])];
    await sql(
      c,
      "DELETE FROM sidecars WHERE node IN (SELECT value FROM json_each(?))",
      JSON.stringify(nodeIds),
    ).run();
  } catch {
    console.error({ event: "sidecar_cleanup_failed", node: target.id });
  }
}

export const collaboration = new Hono<Portal>();

collaboration.get("/options", async (c) => {
  const installationToken = await installation(c.env);
  const [repo, catalog] = await Promise.all([
    taxonomy(c.env, installationToken),
    templates(c.env, installationToken),
  ]);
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
  const rootThread = await loadThread(c, await installation(c.env));
  await sql(
    c,
    "DELETE FROM unread WHERE root=? AND member=?",
    rootThread.id,
    c.var.member.id,
  ).run();
  return c.json((await projectThreads(c, [rootThread]))[0]);
});

collaboration.post(route, async (c) => {
  const kind = kindOf(c);
  const input = createSchema.parse(await c.req.json());
  const { key, previous } = await prepareSubmission(c, input);
  if (previous) return c.json(previous);
  const installationToken = await installation(c.env);
  const repo = await taxonomy(c.env, installationToken);
  if (kind === "issues") await resolveIssueInput(c, installationToken, input);
  if (!input.body.trim()) deny(400);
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
              installationToken,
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
      {
        kind,
        mentions: content.targets,
        assigned: [],
        labels: { token: installationToken, ids: labelIds },
      },
      async () =>
        (
          await mutate<{ discussion: Created }>(
            installationToken,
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
  const installationToken = await installation(c.env);
  const rootThread = await loadThread(c, installationToken);
  if (rootThread.poll) deny();
  const target = targetOf(rootThread, data);
  const people = await loadActors(c);
  const activePeople = people.filter((p) => p.status === "active");

  if (data.action === "answer") await authorizeMember(c, rootThread, people);
  if (["edit", "delete", "state", "assign"].includes(data.action)) {
    await authorizeMember(c, target, people);
  }
  if (["state", "assign"].includes(data.action) && (target !== rootThread || kind !== "issues")) {
    deny(400);
  }

  const ctx: MutationContext = {
    c,
    kind,
    installationToken,
    rootThread,
    target,
    data,
    activePeople,
  };

  switch (data.action) {
    case "comment":
      if (!creation) deny(400);
      return c.json(await createComment(ctx, creation.key));
    case "edit":
      return c.json(await editContribution(ctx));
    case "assign":
      return c.json(await updateAssignments(c, rootThread, activeMemberIds(people, data.assigned)));
    case "state":
      if (!data.state) deny(400);
      await mutate(installationToken, "updateIssue", { id: rootThread.id, state: data.state });
      await recordPortalAction(
        c,
        kind,
        rootThread,
        rootThread.id,
        data.state === "CLOSED" ? "closed" : "reopened",
      );
      await enqueueNotification(c.env, {
        kind,
        number: rootThread.number,
        node: rootThread.id,
        actor: c.var.member.id,
        reason: "state",
      });
      return c.json({ id: rootThread.id, number: rootThread.number });
    case "delete":
      await deleteContribution(installationToken, kind, rootThread, target);
      await cleanupDeletedSidecars(c, rootThread, target);
      return c.json({});
    case "answer":
      if (!rootThread.category?.isAnswerable || target === rootThread) deny(400);
      await mutate(
        installationToken,
        data.remove ? "unmarkDiscussionCommentAsAnswer" : "markDiscussionCommentAsAnswer",
        { id: target.id },
      );
      return c.json({});
  }
});
