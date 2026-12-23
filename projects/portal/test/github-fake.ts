// Model the GitHub GraphQL schema and REST authentication and repository contracts.
export const root = {
  id: "I_1",
  number: 1,
  title: "Walk",
  body: "Intro",
  author: { id: "U_1", login: "native" },
  comments: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } },
  labels: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false } },
  assignees: { nodes: [] },
  issueType: { name: "Task" },
  state: "OPEN",
};
const category = { name: "General", id: "general", slug: "general" };
const label = { name: "Design", id: "L" };
export const repo = {
  id: "R",
  issueTypes: {
    nodes: [
      { name: "Task", id: "T" },
      { name: "Bug", id: "B" },
      { name: "Feature", id: "F" },
    ],
  },
  labels: { nodes: [label] },
  discussionCategories: { nodes: [category] },
  issue: root,
};
function page<T>(nodes: T[]) {
  return { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false } };
}
type Comment = {
  id: string;
  body: string;
  author: { id?: string; login: string };
  updatedAt: string;
  replies?: ReturnType<typeof page<Comment>>;
};
type Thread = Comment & {
  number: number;
  title: string;
  url: string;
  bodyHTML?: string;
  state?: string;
  category?: typeof category;
  issueType?: { name: string };
  labels: ReturnType<typeof page<typeof label>>;
  comments: ReturnType<typeof page<Comment>>;
  assignees?: { nodes: { id: string; login: string }[] };
};
export function githubFake() {
  const issues: Thread[] = [],
    discussions: Thread[] = [];
  const writes: { query: string; variables: { input: Record<string, unknown> }; auth: string }[] =
    [];
  let sequence = 0;
  const board = {
    id: "P",
    number: 1,
    title: "Work",
    field: { id: "F", options: [{ id: "O", name: "Done" }] },
  };
  const status = new Map<string, string>();
  function setStatus(input: Record<string, unknown>) {
    const option = (input.value as { singleSelectOptionId: string }).singleSelectOptionId;
    const item = input.itemId;
    if (
      input.projectId !== board.id ||
      input.fieldId !== board.field.id ||
      typeof item !== "string" ||
      !issues.some((issue) => "P" + issue.number === item) ||
      !board.field.options.some((o) => o.id === option)
    )
      throw Error("Unknown board field or item");
    status.set(item, option);
  }
  function read(query: string, variables: Record<string, unknown>): unknown {
    if (query.includes("organization(")) {
      const project = {
        ...board,
        items: page(
          issues.map((issue) => ({
            id: "P" + issue.number,
            value: status.has("P" + issue.number)
              ? { optionId: status.get("P" + issue.number) }
              : null,
            isArchived: false,
            content: { ...issue, __typename: "Issue", repository: { nameWithOwner: "demo/work" } },
          })),
        ),
      };
      return { organization: { projectV2: project, projectsV2: page([project]) } };
    }
    if (query.includes("... on User{login}")) return { node: { login: "writer" } };
    const get = (items: Thread[]) => items.find((t) => t.number === variables.number) ?? null;
    return {
      repository: {
        ...repo,
        issues: page(issues),
        discussions: page(discussions),
        issue: get(issues),
        discussion: get(discussions),
      },
    };
  }
  function write(query: string): unknown {
    const op = query.match(/\{(\w+)\(input:/)?.[1];
    const last = writes.at(-1);
    if (!op || !last) throw Error("Invalid mutation");
    const input = last.variables.input;
    const author = last.auth.startsWith("Bearer ghu_")
      ? { id: "U_1", login: "writer" }
      : { login: "portal[bot]" };
    const post = { author, body: String(input.body), updatedAt: new Date().toISOString() };
    const roots = [...issues, ...discussions];
    const labels = () =>
      repo.labels.nodes.filter(
        (l) => Array.isArray(input.labelIds) && input.labelIds.includes(l.id),
      );
    const assignees = () => ({
      nodes: Array.isArray(input.assigneeIds)
        ? input.assigneeIds.map((id) => ({ id, login: "writer" }))
        : [],
    });
    if (op === "createIssue" || op === "createDiscussion") return create(op);
    function create(op: string) {
      const issue = op === "createIssue";
      const number = Math.max(0, ...roots.map((r) => r.number)) + 1;
      const id = (issue ? "I_" : "D_") + number;
      const kind = issue ? "issues" : "discussions";
      const item: Thread = {
        ...post,
        id,
        number,
        title: String(input.title),
        url: "https://github.com/demo/work/" + kind + "/" + number,
        comments: page<Comment>([]),
        labels: page(labels()),
        ...(issue
          ? {
              state: "OPEN",
              issueType: repo.issueTypes.nodes.find((t) => t.id === input.issueTypeId),
              assignees: assignees(),
            }
          : { category }),
      };
      (issue ? issues : discussions).push(item);
      return { [op]: { [issue ? "issue" : "discussion"]: { id, number } } };
    }
    const id =
      input.subjectId ??
      input.discussionId ??
      input.labelableId ??
      input.issueId ??
      input.commentId ??
      input.id;
    const thread = roots.find((r) => r.id === id);
    if (op === "addComment" || op === "addDiscussionComment") return comment(op);
    function comment(op: string) {
      if (!thread) throw Error("Unknown comment parent");
      const list = input.replyToId
        ? thread.comments.nodes.find((c) => c.id === input.replyToId)?.replies
        : thread.comments;
      if (!list) throw Error("Unknown reply parent");
      const comment = {
        ...post,
        id: "C_" + ++sequence,
        ...(op === "addComment" ? {} : { replies: page<Comment>([]) }),
      };
      list.totalCount = list.nodes.push(comment);
      return {
        [op]:
          op === "addComment"
            ? { commentEdge: { node: { id: comment.id } } }
            : { comment: { id: comment.id } },
      };
    }
    const lists = roots.flatMap((r) => [
      r.comments,
      ...r.comments.nodes.flatMap((c) => (c.replies ? [c.replies] : [])),
    ]);
    const list = lists.find((l) => l.nodes.some((c) => c.id === id));
    const target = thread ?? list?.nodes.find((c) => c.id === id);
    if (op === "updateProjectV2ItemFieldValue") {
      setStatus(input);
    } else if (op === "addLabelsToLabelable" && thread) {
      thread.labels = page([...new Set([...thread.labels.nodes, ...labels()])]);
    } else if (
      ["updateIssue", "updateDiscussion", "updateIssueComment", "updateDiscussionComment"].includes(
        op,
      ) &&
      target
    )
      update(target);
    else if (
      ["deleteIssue", "deleteDiscussion", "deleteIssueComment", "deleteDiscussionComment"].includes(
        op,
      ) &&
      target
    )
      remove();
    else throw Error("Unexpected GitHub mutation: " + op);
    return { [op]: { clientMutationId: null } };
    function update(target: Comment) {
      if (input.body) target.body = post.body;
      if (thread && input.state) thread.state = String(input.state);
      if (thread && input.title) thread.title = String(input.title);
      if (thread && input.assigneeIds) thread.assignees = assignees();
    }
    function remove() {
      if (list) {
        list.nodes = list.nodes.filter((c) => c.id !== id);
        list.totalCount = list.nodes.length;
      } else
        for (const rows of [issues, discussions]) {
          const index = rows.findIndex((r) => r.id === id);
          if (index >= 0) rows.splice(index, 1);
        }
    }
  }
  function rest(url: string, _init: RequestInit): Response | Promise<Response> {
    if (url.endsWith("/access_token"))
      return Response.json({
        access_token: "ghu_writer",
        refresh_token: "ghr_test",
        expires_in: 28800,
      });
    if (url.endsWith("/user"))
      return Response.json({
        node_id: "U_1",
        login: "writer",
        avatar_url: "https://avatars.githubusercontent.com/u/1",
      });
    if (url.endsWith("/repos/demo/work")) return Response.json({ permissions: { push: true } });
    if (url.endsWith("/writer/permission"))
      return Response.json({ permission: "write", user: { node_id: "U_1", login: "writer" } });
    if (url.startsWith("https://private-user-images.githubusercontent.com/"))
      return new Response("ok");
    if (url.endsWith(".yml")) {
      const type = url.split("/").at(-1)?.slice(0, -4);
      return new Response(
        `name: ${type}\ntype: ${type}\nbody:\n  - type: textarea\n    attributes: {label: Body}\n    validations: {required: true}`,
      );
    }
    throw Error(url);
  }
  const handler = {
    errors: undefined as { type?: string; path?: string[] }[] | undefined,
    read,
    write,
    extra: rest,
    templates: false,
  };
  async function fetch(url: string, init: RequestInit = {}) {
    if (url.endsWith("/app/installations/1/access_tokens"))
      return Response.json({ token: "ghs_app" });
    if (url.endsWith("/graphql")) {
      const { query, variables } = JSON.parse(String(init.body));
      if (!query.startsWith("mutation"))
        return Response.json({ data: handler.read(query, variables) });
      const auth = new Headers(init.headers).get("Authorization") ?? "";
      writes.push({ query, variables, auth });
      return Response.json({ data: await handler.write(query), errors: handler.errors });
    }
    if (url.endsWith("/contents/.github/ISSUE_TEMPLATE"))
      return handler.templates
        ? Response.json(
            ["Bug", "Feature", "Task"].map((name) => ({ type: "file", name: name + ".yml" })),
          )
        : new Response(null, { status: 404 });
    return handler.extra(url, init);
  }
  return { issues, discussions, writes, handler, fetch };
}
