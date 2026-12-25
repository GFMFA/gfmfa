// Model the GitHub GraphQL schema and REST authentication and repository contracts.
export const root = {
  id: "I_1",
  number: 1,
  title: "Walk",
  body: "Intro",
  author: { id: "U_1", login: "native" },
  comments: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } },
  labels: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false } },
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
export function page<T>(nodes: T[]) {
  return { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false } };
}
export type Comment = {
  id: string;
  body: string;
  author: { id?: string; login: string };
  updatedAt: string;
  isAnswer?: boolean;
  replies?: ReturnType<typeof page<Comment>>;
};
type Thread = Comment & {
  number: number;
  title: string;
  url: string;
  bodyHTML?: string;
  state?: string;
  category?: typeof category & { isAnswerable?: boolean };
  issueType?: { name: string };
  labels: ReturnType<typeof page<typeof label>>;
  comments: ReturnType<typeof page<Comment>>;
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
    function connection<T>(field: string, source: ReturnType<typeof page<T>>) {
      const args = query.match(new RegExp(field + "\\(([^)]*)\\)"))?.[1] ?? "";
      const first = Number(args.match(/first:\s*(\d+)/)?.[1]);
      if (!(first > 0 && first <= 100)) throw Error("Invalid page size for " + field);
      const after = args.match(/after:\s*\$(\w+)/)?.[1];
      const cursor = after && variables[after];
      const start = cursor == null ? 0 : Number(atob(String(cursor)));
      if (!Number.isInteger(start) || start < 0) throw Error("Invalid cursor");
      const nodes = source.nodes.slice(start, start + first);
      const end = start + nodes.length;
      return {
        totalCount: source.totalCount,
        nodes,
        pageInfo: {
          endCursor: nodes.length ? btoa(String(end)) : null,
          hasNextPage: end < source.nodes.length,
        },
      };
    }
    const post = (entry: Comment) => entry;
    function replies(entry: Comment) {
      if (!entry.replies) throw Error("Not a discussion comment");
      const result = connection("replies", entry.replies);
      return { ...result, nodes: result.nodes.map(post) };
    }
    function comments(thread: Thread) {
      const result = connection("comments", thread.comments);
      const nodes = result.nodes.map((entry) =>
        query.includes("replies(") ? { ...post(entry), replies: replies(entry) } : post(entry),
      );
      return { ...result, nodes };
    }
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
    const lookup = query.match(/node\(id:\$(\w+)\)\{\.\.\. on DiscussionComment\{/);
    if (lookup) {
      const entry = discussions
        .flatMap((t) => t.comments.nodes)
        .find((c) => c.id === variables[lookup[1]]);
      return { node: entry ? { replies: replies(entry) } : null };
    }
    for (const [kind, items, type] of [
      ["issues", issues, "Issue"],
      ["discussions", discussions, "Discussion"],
    ] as const) {
      if (query.includes(kind + "(")) {
        const result = connection(kind, page(items));
        const nodes = result.nodes.map((item) => ({
          ...item,
          comments: { totalCount: item.comments.totalCount },
        }));
        return { repository: { [kind]: { ...result, nodes } } };
      }
      const field = type.toLowerCase();
      if (query.includes(field + "(number:")) {
        const item = items.find((t) => t.number === variables.number);
        return { repository: { [field]: item ? { ...item, comments: comments(item) } : null } };
      }
    }
    return { repository: repo };
  }

  function resolveLabels(input: Record<string, unknown>) {
    return repo.labels.nodes.filter(
      (l) => Array.isArray(input.labelIds) && input.labelIds.includes(l.id),
    );
  }

  function createThread(
    op: string,
    input: Record<string, unknown>,
    post: { author: { login: string }; body: string; updatedAt: string },
  ) {
    const issue = op === "createIssue";
    const roots = [...issues, ...discussions];
    const number = Math.max(0, ...roots.map((r) => r.number)) + 1;
    const id = (issue ? "I_" : "D_") + number;
    const kind = issue ? "issues" : "discussions";
    const item: Thread = {
      ...post,
      id,
      number,
      title: String(input.title),
      url: `https://github.com/demo/work/${kind}/${number}`,
      comments: page<Comment>([]),
      labels: page(resolveLabels(input)),
      ...(issue
        ? {
            state: "OPEN",
            issueType: repo.issueTypes.nodes.find((t) => t.id === input.issueTypeId),
          }
        : { category }),
    };
    (issue ? issues : discussions).push(item);
    return { [op]: { [issue ? "issue" : "discussion"]: { id, number } } };
  }

  function createComment(
    op: string,
    thread: Thread | undefined,
    input: Record<string, unknown>,
    post: { author: { login: string }; body: string; updatedAt: string },
  ) {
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

  const UPDATE_OPS = new Set([
    "updateIssue",
    "updateDiscussion",
    "updateIssueComment",
    "updateDiscussionComment",
  ]);
  const DELETE_OPS = new Set([
    "deleteIssue",
    "deleteDiscussion",
    "deleteIssueComment",
    "deleteDiscussionComment",
  ]);

  function deleteNode(id: unknown, list: ReturnType<typeof page<Comment>> | undefined) {
    if (list) {
      list.nodes = list.nodes.filter((c) => c.id !== id);
      list.totalCount = list.nodes.length;
      return;
    }
    for (const rows of [issues, discussions]) {
      const index = rows.findIndex((r) => r.id === id);
      if (index >= 0) rows.splice(index, 1);
    }
  }

  function updateNode(
    thread: Thread | undefined,
    target: Comment,
    input: Record<string, unknown>,
    body: string,
  ) {
    if (input.body) target.body = body;
    if (thread && input.state) thread.state = String(input.state);
    if (thread && input.title) thread.title = String(input.title);
  }

  function mutateTarget(
    op: string,
    id: unknown,
    thread: Thread | undefined,
    list: ReturnType<typeof page<Comment>> | undefined,
    target: Comment | undefined,
    input: Record<string, unknown>,
    body: string,
  ) {
    if (op === "updateProjectV2ItemFieldValue") {
      setStatus(input);
      return;
    }
    if (op === "addLabelsToLabelable" && thread) {
      thread.labels = page([...new Set([...thread.labels.nodes, ...resolveLabels(input)])]);
      return;
    }
    if (UPDATE_OPS.has(op) && target) {
      updateNode(thread, target, input, body);
      return;
    }
    if (DELETE_OPS.has(op) && target) {
      deleteNode(id, list);
      return;
    }
    if (
      (op === "markDiscussionCommentAsAnswer" || op === "unmarkDiscussionCommentAsAnswer") &&
      target
    ) {
      target.isAnswer = op === "markDiscussionCommentAsAnswer";
      return;
    }
    throw Error(`Unexpected GitHub mutation: ${op}`);
  }

  function write(query: string): unknown {
    const op = query.match(/\{(\w+)\(input:/)?.[1];
    const last = writes.at(-1);
    if (!op || !last) throw Error("Invalid mutation");
    if (!last.auth.startsWith("Bearer ghs_")) throw Error("Expected installation token");
    const input = last.variables.input;
    if ("assigneeIds" in input) throw Error("Portal must not mutate native GitHub assignees");
    const post = {
      author: { login: "portal[bot]" },
      body: String(input.body ?? ""),
      updatedAt: new Date().toISOString(),
    };
    if (op === "createIssue" || op === "createDiscussion") return createThread(op, input, post);
    const roots = [...issues, ...discussions];
    const id =
      input.subjectId ??
      input.discussionId ??
      input.labelableId ??
      input.issueId ??
      input.commentId ??
      input.id;
    const thread = roots.find((r) => r.id === id);
    if (op === "addComment" || op === "addDiscussionComment") {
      return createComment(op, thread, input, post);
    }
    const lists = roots.flatMap((r) => [
      r.comments,
      ...r.comments.nodes.flatMap((c) => (c.replies ? [c.replies] : [])),
    ]);
    const list = lists.find((l) => l.nodes.some((c) => c.id === id));
    mutateTarget(
      op,
      id,
      thread,
      list,
      thread ?? list?.nodes.find((c) => c.id === id),
      input,
      post.body,
    );
    return { [op]: { clientMutationId: null } };
  }

  function defaultTemplate(name: string) {
    const type = name.slice(0, -4);
    return `name: ${type}\ntype: ${type}\nbody:\n  - type: textarea\n    attributes: {label: Body}\n    validations: {required: true}`;
  }

  function rest(url: string, _init: RequestInit): Response | Promise<Response> {
    if (url.endsWith("/access_token")) {
      return Response.json({ access_token: "ghu_oauth_once" });
    }
    if (url.endsWith("/user")) {
      return Response.json({
        node_id: "U_1",
        login: "writer",
        avatar_url: "https://avatars.githubusercontent.com/u/1",
      });
    }
    if (url.startsWith("https://private-user-images.githubusercontent.com/")) {
      return new Response("ok");
    }
    const name = decodeURIComponent(url.split("/").at(-1) ?? "");
    if (handler.templateFiles && Object.hasOwn(handler.templateFiles, name)) {
      return new Response(handler.templateFiles[name]);
    }
    if (name.endsWith(".yml")) {
      return new Response(defaultTemplate(name));
    }
    throw Error("Unexpected GitHub REST call: " + url);
  }

  const handler = {
    errors: undefined as { type?: string; path?: string[] }[] | undefined,
    read,
    write,
    extra: rest,
    templates: false,
    templateFiles: undefined as Record<string, string> | undefined,
    mints: 0,
    appLookups: 0,
    lifetime: 3600 as number | undefined,
  };

  async function fetch(url: string, init: RequestInit = {}) {
    if (url === "https://api.github.com/app") {
      handler.appLookups++;
      return Response.json({ slug: "portal" });
    }
    if (/^https:\/\/api\.github\.com\/app\/installations\/\d+\/access_tokens$/.test(url)) {
      const token = ++handler.mints === 1 ? "ghs_app" : "ghs_app_" + handler.mints;
      const expires_at =
        handler.lifetime === undefined
          ? undefined
          : new Date(Date.now() + handler.lifetime * 1000).toISOString();
      return Response.json({ token, expires_at }, { status: 201 });
    }
    if (url.endsWith("/graphql")) {
      const { query, variables } = JSON.parse(String(init.body));
      if (!query.startsWith("mutation")) {
        return Response.json({ data: handler.read(query, variables) });
      }
      const auth = new Headers(init.headers).get("Authorization") ?? "";
      writes.push({ query, variables, auth });
      return Response.json({ data: await handler.write(query), errors: handler.errors });
    }
    if (url.endsWith("/contents/.github/ISSUE_TEMPLATE")) {
      if (handler.templateFiles) {
        return Response.json(
          Object.keys(handler.templateFiles).map((name) => ({ type: "file", name })),
        );
      }
      return handler.templates
        ? Response.json(
            ["Bug", "Feature", "Task"].map((name) => ({ type: "file", name: name + ".yml" })),
          )
        : new Response(null, { status: 404 });
    }
    return handler.extra(url, init);
  }

  return { issues, discussions, writes, handler, fetch };
}
